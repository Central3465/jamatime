import { MicrophoneCapture, type CaptureWindow } from "../audio/capture";
import type { AudioClassifier } from "../audio/classifier";
import { DetectionEngine, type EngineSnapshot } from "../audio/engine";
import { averageLabelScores } from "../audio/instrument-scoring";
import { estimatePitch } from "../audio/pitch";
import type { AppSettings } from "../core/settings";
import type { Instrument } from "../core/types";
import type { Store } from "../db/store";
import { PracticeTracker, type TrackerState } from "./tracker";

/**
 * LiveTracking — owns the microphone and wires
 *   MicrophoneCapture → AudioClassifier → DetectionEngine → PracticeTracker.
 *
 * The microphone is only ever opened by an explicit `start()` call from a
 * user gesture; nothing here starts it automatically.
 */

export type MicStatus = "off" | "starting" | "on" | "denied" | "error";
export type ModelStatus = "idle" | "loading" | "ready" | "failed";

export interface LiveState {
  mic: MicStatus;
  micLabel: string;
  model: ModelStatus;
  modelError: string | null;
  error: string | null;
  engine: EngineSnapshot;
  tracker: TrackerState;
  inferenceMs: number;
  /** Activity-only mode when the classifier could not be loaded. */
  degraded: boolean;
}

export interface LiveOptions {
  store: Store;
  classifier: AudioClassifier;
  settings: AppSettings;
  instruments: Instrument[];
  device: string;
  platform: string;
  onSessionChanged?: () => void;
}

const HOP_SECONDS = 0.5;

export class LiveTracking {
  private capture: MicrophoneCapture | null = null;
  private engine: DetectionEngine;
  readonly tracker: PracticeTracker;
  private settings: AppSettings;
  private instruments: Instrument[];
  private listeners = new Set<(s: LiveState) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private lastSessionKey = "";
  private s: Omit<LiveState, "engine" | "tracker">;

  constructor(private readonly opts: LiveOptions) {
    this.settings = opts.settings;
    this.instruments = opts.instruments;
    this.engine = new DetectionEngine(this.engineConfig(null));
    this.tracker = new PracticeTracker({
      store: opts.store,
      settings: opts.settings,
      detector: opts.classifier.id,
      device: opts.device,
      platform: opts.platform,
    });
    this.s = { mic: "off", micLabel: "", model: "idle", modelError: null, error: null, inferenceMs: 0, degraded: false };
    this.tracker.subscribe((t) => {
      const key = `${t.sessionId}|${t.status}|${t.instrumentId}`;
      if (key !== this.lastSessionKey) {
        this.lastSessionKey = key;
        this.opts.onSessionChanged?.();
      }
      this.emit();
    });
  }

  private engineConfig(locked: string | null) {
    return {
      instruments: this.instruments.filter((i) => i.enabled),
      minConfidence: this.settings.minConfidence,
      gracePeriodSeconds: this.settings.gracePeriodSeconds,
      sensitivity: this.settings.sensitivity,
      ignoreSpeech: this.settings.ignoreSpeech,
      ignoreLikelyRecordings: this.settings.ignoreLikelyRecordings,
      trackUnidentified: this.settings.trackUnidentified,
      lockedInstrumentId: locked,
    };
  }

  get state(): LiveState {
    return { ...this.s, engine: this.engine.state, tracker: this.tracker.state };
  }

  get analyser(): AnalyserNode | null {
    return this.capture?.analyser ?? null;
  }

  subscribe(fn: (s: LiveState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const st = this.state;
    for (const l of this.listeners) l(st);
  }

  private patch(p: Partial<LiveState>) {
    this.s = { ...this.s, ...p };
    this.emit();
  }

  update(settings: AppSettings, instruments: Instrument[]) {
    this.settings = settings;
    this.instruments = instruments;
    this.engine.configure(this.engineConfig(this.engine.config.lockedInstrumentId));
    this.tracker.updateSettings(settings);
  }

  /** Loads the on-device model (also used to pre-warm it before the mic is opened). */
  async loadModel(): Promise<void> {
    if (this.s.model === "ready" || this.s.model === "loading") return;
    this.patch({ model: "loading", modelError: null });
    try {
      await this.opts.classifier.load();
      this.patch({ model: "ready", degraded: false });
    } catch (e) {
      console.error("[live] model failed to load", e);
      this.patch({ model: "failed", modelError: e instanceof Error ? e.message : String(e), degraded: true });
    }
  }

  /** Opens the microphone. Must be triggered by an explicit user action. */
  async start(deviceId?: string): Promise<void> {
    if (this.capture?.active || this.s.mic === "starting") return;
    this.patch({ mic: "starting", error: null });
    await this.loadModel();
    const capture = new MicrophoneCapture({
      targetRate: this.opts.classifier.sampleRate,
      windowSamples: this.opts.classifier.windowSamples,
      hopSeconds: HOP_SECONDS,
      deviceId,
      processing: this.settings.micNoiseSuppression,
      onWindow: (w) => void this.onWindow(w),
    });
    try {
      await capture.start();
    } catch (e) {
      const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
      this.patch({
        mic: denied ? "denied" : "error",
        error: denied
          ? "Microphone access was blocked. Allow it in your browser or system settings, then try again."
          : `Could not open the microphone: ${e instanceof Error ? e.message : e}`,
      });
      if (denied) await this.opts.store.logEvent("mic_permission_denied", null, {});
      return;
    }
    this.capture = capture;
    this.engine.reset();
    await this.tracker.start();
    this.timer = setInterval(() => void this.tracker.heartbeatTick(), 5000);
    this.patch({ mic: "on", micLabel: capture.trackLabel });
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const events = this.engine.forcePause();
    this.capture?.stop();
    this.capture = null;
    await this.tracker.stop(events);
    this.engine.reset();
    this.engine.configure({ lockedInstrumentId: null });
    this.patch({ mic: "off", micLabel: "" });
  }

  private async onWindow(w: CaptureWindow) {
    // Drop a window rather than queueing if inference falls behind.
    if (this.busy) return;
    this.busy = true;
    try {
      let scores = null;
      if (this.s.model === "ready") {
        const t0 = performance.now();
        scores = averageLabelScores(this.opts.classifier.classify(w.samples));
        const ms = performance.now() - t0;
        this.s.inferenceMs = this.s.inferenceMs ? this.s.inferenceMs * 0.9 + ms * 0.1 : ms;
      }
      const pitch = estimatePitch(w.samples, this.opts.classifier.sampleRate);
      const events = this.engine.process({ time: w.time, levelDb: w.levelDb, scores, dt: w.dt, pitch });
      await this.tracker.onFrame(events, this.engine.state);
    } catch (e) {
      this.patch({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.busy = false;
    }
  }

  /** Manual override: lock to an instrument, or `null` for automatic detection. */
  async lockInstrument(instrumentId: string | null) {
    const events = this.engine.lock(instrumentId, Date.now() / 1000);
    await this.tracker.lockInstrument(instrumentId, events);
    this.emit();
  }

  /** Relabel what has been tracked since the last instrument change. */
  async correctCurrent(instrumentId: string) {
    await this.tracker.correctCurrentSegment(instrumentId);
    // Keep following the corrected instrument without locking it.
    this.engine.lock(instrumentId, Date.now() / 1000);
    this.engine.configure({ lockedInstrumentId: null });
    this.opts.onSessionChanged?.();
  }
}
