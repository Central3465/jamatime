import { totalDuration } from "../core/durations";
import { heartbeatFieldsHash } from "../core/hash";
import { nowSeconds, uuid } from "../core/ids";
import { effectiveTimeout, type AppSettings } from "../core/settings";
import type { DetectionSource, PracticeHeartbeat } from "../core/types";
import type { EngineEvent, EngineSnapshot } from "../audio/engine";
import type { Store } from "../db/store";

/**
 * PracticeTracker — turns detection events into heartbeats and sessions.
 *
 * Heartbeat emission rules (see core/durations.ts for how they are counted):
 *  - one heartbeat when playing starts (timestamped at the first sound);
 *  - one every `heartbeatIntervalSeconds` while playing, timestamped at the
 *    most recent *audible* moment, never at "now", so silence at the end of a
 *    phrase is never counted;
 *  - on an instrument change, a closing heartbeat for the old instrument and
 *    an opening one for the new instrument, both at the change time;
 *  - on pause, a final heartbeat at the last audible moment followed by an
 *    explicit `paused` marker.
 *
 * Sessions: a session stays open across pauses and closes after
 * `sessionGapMinutes` of silence or when the microphone is stopped. On start,
 * a recent unfinished session (e.g. the app crashed or was reloaded) is
 * resumed; stale ones are finalised from their stored heartbeats.
 *
 * Writes are buffered and retried; duplicates are harmless because the
 * database rejects repeated fields hashes.
 */

export type TrackerStatus = "off" | "listening" | "playing" | "paused";

export interface TrackerState {
  status: TrackerStatus;
  sessionId: string | null;
  sessionStartedAt: number | null;
  instrumentId: string | null;
  source: DetectionSource;
  liveSeconds: number;
  pendingWrites: number;
  lastError: string | null;
  heartbeatsThisSession: number;
}

export interface TrackerOptions {
  store: Store;
  settings: AppSettings;
  detector: string;
  device: string;
  platform: string;
  now?: () => number;
}

const MAX_BUFFER = 20_000;
const REBUILD_EVERY_SECONDS = 5;

export class PracticeTracker {
  private store: Store;
  private settings: AppSettings;
  private readonly detector: string;
  private readonly device: string;
  private readonly platform: string;
  private readonly now: () => number;

  private status: TrackerStatus = "off";
  private sessionId: string | null = null;
  private sessionStartedAt: number | null = null;
  private sessionBeats: PracticeHeartbeat[] = [];
  private pending: PracticeHeartbeat[] = [];
  private instrumentId: string | null = null;
  private confidence = 0;
  private locked = false;
  private lastBeatTime = 0;
  private lastSoundTime: number | null = null;
  private lastActivityTime = 0;
  private segmentHint = 0;
  private lastRebuild = 0;
  private lastError: string | null = null;
  private queue: Promise<void> = Promise.resolve();
  private listeners = new Set<(s: TrackerState) => void>();

  constructor(opts: TrackerOptions) {
    this.store = opts.store;
    this.settings = opts.settings;
    this.detector = opts.detector;
    this.device = opts.device;
    this.platform = opts.platform;
    this.now = opts.now ?? nowSeconds;
  }

  updateSettings(settings: AppSettings) {
    this.settings = settings;
  }

  subscribe(fn: (s: TrackerState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  get state(): TrackerState {
    return {
      status: this.status,
      sessionId: this.sessionId,
      sessionStartedAt: this.sessionStartedAt,
      instrumentId: this.instrumentId,
      source: this.locked ? "manual" : "auto",
      liveSeconds: this.liveSeconds(),
      pendingWrites: this.pending.length,
      lastError: this.lastError,
      heartbeatsThisSession: this.sessionBeats.length,
    };
  }

  private get timeout() {
    return effectiveTimeout(this.settings);
  }

  /** Practised seconds in the current session, including the ongoing stretch. */
  liveSeconds(): number {
    if (!this.sessionId) return 0;
    const beats = [...this.sessionBeats];
    if (this.status === "playing" && this.lastSoundTime && this.lastSoundTime > this.lastBeatTime) {
      beats.push(this.makeBeat(this.lastSoundTime, "playing", true));
    }
    return totalDuration(beats, { timeoutSeconds: this.timeout });
  }

  /** Serialises all async work so events are applied strictly in order. */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(fn).catch((e) => {
      this.lastError = e instanceof Error ? e.message : String(e);
      console.error("[tracker]", e);
    });
    return this.queue.then(() => this.emit());
  }

  private emit() {
    const s = this.state;
    for (const l of this.listeners) l(s);
  }

  /** Finalises unfinished sessions older than the session gap. Call at app start. */
  recover(): Promise<void> {
    return this.enqueue(async () => {
      const gap = this.settings.sessionGapMinutes * 60;
      for (const s of await this.store.activeSessions()) {
        if (s.id === this.sessionId) continue;
        const beats = await this.store.heartbeatsForSession(s.id);
        const last = beats.length ? beats[beats.length - 1].time : s.endedAt;
        if (this.now() - last > gap) {
          await this.store.finalizeSession(s.id, this.timeout);
          await this.store.logEvent("recovered_after_restart", s.id, { heartbeats: beats.length });
        } else {
          // Make sure stats include what was recorded before the restart.
          await this.store.rebuildSession(s.id, this.timeout);
        }
      }
    });
  }

  start(): Promise<void> {
    return this.enqueue(async () => {
      if (this.status !== "off") return;
      this.status = "listening";
      await this.store.logEvent("mic_started", null, { device: this.device, platform: this.platform });
    }).then(() => this.recover());
  }

  /** Stops tracking: closes the stretch, flushes and finalises the session. */
  stop(pauseEvents: EngineEvent[] = []): Promise<void> {
    return this.enqueue(async () => {
      for (const e of pauseEvents) await this.apply(e);
      await this.flush();
      if (this.sessionId) await this.closeSession();
      if (this.status !== "off") await this.store.logEvent("mic_stopped", null, {});
      this.status = "off";
      this.locked = false;
    });
  }

  /** Feed engine output for one analysis frame. */
  onFrame(events: EngineEvent[], snapshot: EngineSnapshot): Promise<void> {
    return this.enqueue(async () => {
      for (const e of events) await this.apply(e);
      if (this.status === "playing") {
        this.confidence = snapshot.confidence;
        if (snapshot.lastSoundTime) this.lastSoundTime = snapshot.lastSoundTime;
        if (this.lastSoundTime && this.lastSoundTime - this.lastBeatTime >= this.settings.heartbeatIntervalSeconds) {
          this.beat(this.lastSoundTime, "playing", snapshot.levelDb);
        }
      }
      await this.tick();
    });
  }

  /** Periodic housekeeping: flush buffered heartbeats, refresh the session, close idle sessions. */
  private async tick() {
    const now = this.now();
    if (this.pending.length) await this.flush();
    if (this.sessionId && now - this.lastRebuild >= REBUILD_EVERY_SECONDS && this.pending.length === 0) {
      this.lastRebuild = now;
      await this.store.rebuildSession(this.sessionId, this.timeout);
    }
    if (this.sessionId && this.status !== "playing" && now - this.lastActivityTime > this.settings.sessionGapMinutes * 60) {
      await this.closeSession();
      if (this.status === "paused") this.status = "listening";
    }
  }

  /** Called on a timer by the host even when no frames arrive (e.g. tab hidden). */
  heartbeatTick(): Promise<void> {
    return this.enqueue(() => this.tick());
  }

  private async apply(e: EngineEvent) {
    switch (e.type) {
      case "playing_started": {
        await this.ensureSession(e.time);
        this.status = "playing";
        this.instrumentId = this.locked ? this.instrumentId : e.instrumentId;
        this.confidence = e.confidence;
        this.lastSoundTime = e.time;
        this.beat(e.time, "playing");
        await this.store.logEvent("playing_started", this.sessionId, { instrumentId: this.instrumentId, confidence: e.confidence });
        break;
      }
      case "instrument_changed": {
        if (this.status !== "playing" || !this.sessionId) {
          this.instrumentId = e.to;
          break;
        }
        const t = Math.max(e.time, this.lastBeatTime);
        if (t > this.lastBeatTime) this.beat(t, "playing");
        this.instrumentId = e.to;
        this.confidence = e.confidence;
        this.segmentHint++;
        this.beat(t + 0.001, "playing");
        await this.store.logEvent("instrument_changed", this.sessionId, { from: e.from, to: e.to, confidence: e.confidence });
        break;
      }
      case "playing_paused": {
        if (this.status !== "playing" || !this.sessionId) break;
        if (e.time > this.lastBeatTime) this.beat(e.time, "playing");
        this.beat(Math.max(e.time, this.lastBeatTime) + 0.001, "paused");
        this.status = "paused";
        this.lastActivityTime = e.time;
        await this.flush();
        await this.store.rebuildSession(this.sessionId, this.timeout);
        await this.store.logEvent("playing_paused", this.sessionId, { at: e.time });
        break;
      }
    }
  }

  private async ensureSession(t: number) {
    const gap = this.settings.sessionGapMinutes * 60;
    if (this.sessionId) {
      if (t - this.lastActivityTime <= gap) {
        await this.store.logEvent("session_resumed", this.sessionId, {});
        return;
      }
      await this.closeSession();
    }
    // Resume a recent unfinished session (app restarted/reloaded mid-practice).
    const active = await this.store.activeSessions();
    for (const s of active.reverse()) {
      const beats = await this.store.heartbeatsForSession(s.id);
      const last = beats.length ? beats[beats.length - 1].time : s.startedAt;
      if (t - last <= gap && t >= last) {
        this.sessionId = s.id;
        this.sessionStartedAt = s.startedAt;
        this.sessionBeats = beats;
        this.lastBeatTime = last;
        this.segmentHint = beats.reduce((m, b) => Math.max(m, b.segmentHint), 0);
        // Close the pre-restart stretch explicitly so the downtime isn't counted.
        if (beats.length && beats[beats.length - 1].status !== "paused") this.beat(last + 0.001, "paused");
        await this.store.logEvent("session_resumed", s.id, { afterRestart: true });
        return;
      }
    }
    const id = uuid();
    await this.store.createSession(id, t);
    this.sessionId = id;
    this.sessionStartedAt = t;
    this.sessionBeats = [];
    this.lastBeatTime = 0;
    this.segmentHint = 0;
  }

  private async closeSession() {
    if (!this.sessionId) return;
    if (this.status === "playing" && this.lastSoundTime) {
      if (this.lastSoundTime > this.lastBeatTime) this.beat(this.lastSoundTime, "playing");
      this.beat(this.lastSoundTime + 0.001, "paused");
    }
    await this.flush();
    if (this.pending.length) {
      // Couldn't persist: keep the session open, recovery will finalise it later.
      return;
    }
    await this.store.finalizeSession(this.sessionId, this.timeout);
    this.sessionId = null;
    this.sessionStartedAt = null;
    this.sessionBeats = [];
    this.lastBeatTime = 0;
    this.lastSoundTime = null;
    if (this.status === "playing") this.status = "listening";
  }

  private makeBeat(time: number, status: "playing" | "paused", virtual = false, levelDb: number | null = null): PracticeHeartbeat {
    const base = {
      userId: this.store.userId,
      sessionId: this.sessionId!,
      time,
      instrumentId: this.instrumentId,
      status,
      source: (this.locked ? "manual" : "auto") as DetectionSource,
    };
    return {
      ...base,
      id: virtual ? "virtual" : uuid(),
      confidence: Math.max(0, Math.min(1, this.confidence)),
      detector: this.detector,
      device: this.device,
      platform: this.platform,
      levelDb: levelDb !== null && Number.isFinite(levelDb) ? Math.round(levelDb * 10) / 10 : null,
      segmentHint: this.segmentHint,
      fieldsHash: heartbeatFieldsHash(base),
      createdAt: this.now(),
    };
  }

  private beat(time: number, status: "playing" | "paused", levelDb: number | null = null) {
    if (!this.sessionId) return;
    const hb = this.makeBeat(time, status, false, levelDb);
    this.sessionBeats.push(hb);
    this.pending.push(hb);
    if (this.pending.length > MAX_BUFFER) this.pending.splice(0, this.pending.length - MAX_BUFFER);
    this.lastBeatTime = Math.max(this.lastBeatTime, time);
    if (status === "playing") this.lastActivityTime = time;
  }

  private async flush() {
    if (!this.pending.length) return;
    const batch = this.pending.slice();
    try {
      await this.store.insertHeartbeats(batch);
      this.pending.splice(0, batch.length);
      this.lastError = null;
    } catch (e) {
      this.lastError = `Could not save heartbeats (will retry): ${e instanceof Error ? e.message : e}`;
    }
  }

  // --------------------------------------------------------- manual control

  /** Lock tracking to an instrument (or `null` to return to automatic detection). */
  lockInstrument(instrumentId: string | null, engineEvents: EngineEvent[]): Promise<void> {
    return this.enqueue(async () => {
      this.locked = instrumentId !== null;
      for (const e of engineEvents) await this.apply(e);
      if (instrumentId !== null) this.instrumentId = instrumentId;
      await this.store.logEvent(instrumentId ? "instrument_locked" : "instrument_unlocked", this.sessionId, { instrumentId });
    });
  }

  /**
   * "That wasn't a violin, it was a cello": relabels the current segment
   * (everything since the last instrument change) of the live session.
   */
  correctCurrentSegment(instrumentId: string): Promise<void> {
    return this.enqueue(async () => {
      if (!this.sessionId) return;
      await this.flush();
      const hint = this.segmentHint;
      const seg = this.sessionBeats.filter((b) => b.segmentHint === hint);
      if (!seg.length) return;
      const from = seg[0].time;
      const to = seg[seg.length - 1].time;
      await this.store.correctHeartbeats(this.sessionId, from, to, instrumentId, this.timeout);
      for (const b of this.sessionBeats) {
        if (b.segmentHint === hint && b.status === "playing") {
          b.instrumentId = instrumentId;
          b.source = "corrected";
        }
      }
      this.instrumentId = instrumentId;
    });
  }
}
