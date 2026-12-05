import { rmsDb } from "./activity";
import { StreamingResampler } from "./resampler";

/**
 * Microphone capture. Audio stays in memory: a ~1 s ring buffer at the
 * model's sample rate that is overwritten continuously. Nothing is recorded
 * to disk or sent anywhere.
 */
export interface CaptureWindow {
  /** The most recent `windowSamples` samples at the target rate. */
  samples: Float32Array;
  /** dBFS level of the newest hop. */
  levelDb: number;
  /** Epoch seconds when the newest sample was captured (approx.). */
  time: number;
  /** Seconds of new audio since the previous window. */
  dt: number;
}

export interface CaptureOptions {
  targetRate: number;
  windowSamples: number;
  hopSeconds: number;
  deviceId?: string;
  /** Browser processing (echo cancellation/noise suppression/AGC). Off by default: it mangles instruments. */
  processing?: boolean;
  onWindow: (w: CaptureWindow) => void;
}

export type MicPermission = "granted" | "denied" | "prompt" | "unsupported";

export async function queryMicPermission(): Promise<MicPermission> {
  if (!navigator.mediaDevices?.getUserMedia) return "unsupported";
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return status.state as MicPermission;
  } catch {
    return "prompt"; // Safari/WebKit: no permissions API for the mic.
  }
}

export async function listInputDevices(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
}

export class MicrophoneCapture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private mute: GainNode | null = null;
  analyser: AnalyserNode | null = null;
  private ring: Float32Array;
  private filled = 0;
  private sinceHop = 0;
  private resampler: StreamingResampler | null = null;
  private hopSamples: number;
  private lastHopEnd = 0;

  constructor(private readonly opts: CaptureOptions) {
    this.ring = new Float32Array(opts.windowSamples);
    this.hopSamples = Math.round(opts.hopSeconds * opts.targetRate);
  }

  get active(): boolean {
    return this.stream !== null;
  }

  get trackLabel(): string {
    return this.stream?.getAudioTracks()[0]?.label ?? "";
  }

  /** Prompts for permission if needed. Throws DOMException NotAllowedError when refused. */
  async start(): Promise<void> {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This platform does not expose a microphone API");
    const p = this.opts.processing ?? false;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: this.opts.deviceId ? { exact: this.opts.deviceId } : undefined,
        echoCancellation: p,
        noiseSuppression: p,
        autoGainControl: p,
        channelCount: 1,
      },
      video: false,
    });
    try {
      const ctx = new AudioContext();
      this.ctx = ctx;
      if (ctx.state === "suspended") await ctx.resume();
      await ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/pcm-capture.js`);
      const source = ctx.createMediaStreamSource(this.stream);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.6;
      this.node = new AudioWorkletNode(ctx, "jamtime-pcm-capture");
      this.mute = ctx.createGain();
      this.mute.gain.value = 0; // keep the graph pulling without playing the mic back
      source.connect(this.analyser);
      source.connect(this.node);
      this.node.connect(this.mute).connect(ctx.destination);
      this.resampler = new StreamingResampler(ctx.sampleRate, this.opts.targetRate);
      this.lastHopEnd = Date.now() / 1000;
      this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.push(e.data);
    } catch (e) {
      this.stop();
      throw e;
    }
  }

  private push(chunk: Float32Array) {
    if (!this.resampler) return;
    const res = this.resampler.process(chunk);
    const n = this.ring.length;
    if (res.length >= n) {
      this.ring.set(res.subarray(res.length - n));
    } else {
      this.ring.copyWithin(0, res.length);
      this.ring.set(res, n - res.length);
    }
    this.filled = Math.min(n, this.filled + res.length);
    this.sinceHop += res.length;
    if (this.sinceHop >= this.hopSamples && this.filled >= n) {
      const hop = Math.min(this.sinceHop, n);
      const now = Date.now() / 1000;
      const dt = now - this.lastHopEnd;
      this.lastHopEnd = now;
      this.sinceHop = 0;
      this.opts.onWindow({
        samples: this.ring.slice(),
        levelDb: rmsDb(this.ring, n - hop, n),
        time: now,
        dt: Math.min(Math.max(dt, 0.05), 5),
      });
    }
  }

  stop() {
    this.node?.port.close();
    this.node?.disconnect();
    this.analyser?.disconnect();
    this.mute?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => undefined);
    this.node = null;
    this.analyser = null;
    this.mute = null;
    this.stream = null;
    this.ctx = null;
    this.resampler = null;
    this.filled = 0;
    this.sinceHop = 0;
    this.ring.fill(0);
  }
}
