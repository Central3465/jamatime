import { minPitchFor } from "../core/instruments";
import type { Instrument } from "../core/types";
import { ActivityDetector } from "./activity";
import { rankInstruments, scoreInstruments, type InstrumentEvidence, type LabelScores } from "./instrument-scoring";
import type { PitchEstimate } from "./pitch";

/**
 * DetectionEngine — the decision layer between raw model output and
 * practice tracking. Pure and synchronous: feed it analysis frames (input
 * level + YAMNet label scores, roughly every 0.5 s) and it emits
 * playing/paused/instrument-changed events. No timers, no DOM, so it is
 * fully unit-testable and can run on any platform.
 *
 * Pipeline per frame:
 *  1. Activity gate — is the input meaningfully above the adaptive noise floor?
 *  2. Verdict — is it music, speech, a likely recording, or just noise?
 *  3. Instrument evidence — YAMNet label scores mapped to instruments, with a
 *     pitch-range prior (a confident fundamental below an instrument's range
 *     rules it out), smoothed by an exponential moving average + hysteresis so
 *     one ambiguous window can't flip the instrument.
 *  4. State machine — idle → playing after `startFrames` sounding frames;
 *     playing → paused once silence exceeds the grace period (rests between
 *     notes and phrases don't stop the clock).
 */

export type FrameVerdict =
  /** Below the activity threshold. */
  | "quiet"
  /** Musical sound from an enabled instrument (or unidentified music). */
  | "music"
  /** Activity-only mode (classifier unavailable): loud sound counts. */
  | "sound"
  | "speech"
  /** Looks like recorded/produced music or several instruments at once. */
  | "recording"
  /** Loud but not musical (noise, clatter, typing…). */
  | "not_music";

export type EngineInstrument = Pick<Instrument, "id" | "modelLabels" | "minConfidence">;

export interface EngineConfig {
  instruments: EngineInstrument[];
  minConfidence: number;
  gracePeriodSeconds: number;
  sensitivity: number;
  ignoreSpeech: boolean;
  ignoreLikelyRecordings: boolean;
  /**
   * Count music whose instrument can't be identified. Off by default: then
   * only enabled instruments are tracked, which also keeps most background
   * music (strong "Music", no clear instrument) out of practice time.
   */
  trackUnidentified: boolean;
  lockedInstrumentId: string | null;
}

export interface EngineFrame {
  /** Epoch seconds at the end of the analysed window. */
  time: number;
  /** Level of the most recent hop (dBFS). */
  levelDb: number;
  /** Model output for the window, or null when no classifier is available. */
  scores: LabelScores | null;
  /** Seconds since the previous frame. */
  dt: number;
  /** Optional monophonic pitch estimate of the newest audio. */
  pitch?: PitchEstimate | null;
}

export type EngineEvent =
  | { type: "playing_started"; time: number; instrumentId: string | null; confidence: number }
  | { type: "instrument_changed"; time: number; from: string | null; to: string | null; confidence: number }
  | { type: "playing_paused"; time: number; instrumentId: string | null };

export interface EngineSnapshot {
  time: number;
  playing: boolean;
  verdict: FrameVerdict;
  levelDb: number;
  noiseFloorDb: number;
  thresholdDb: number;
  instrumentId: string | null;
  confidence: number;
  locked: boolean;
  candidates: { id: string; score: number }[];
  music: number;
  speech: number;
  recorded: number;
  topLabels: { label: string; score: number }[];
  lastSoundTime: number | null;
}

/** Tunables that are not user settings. */
export const ENGINE_CONSTANTS = {
  startFrames: 2,
  switchFrames: 4,
  identifyFrames: 2,
  switchMargin: 0.05,
  smoothing: 0.4,
  musicThreshold: 0.2,
  speechThreshold: 0.4,
  recordedThreshold: 0.3,
  ensembleScore: 0.4,
  ensembleCount: 3,
  /** Relative identification: a clear winner while "Music" is strong. */
  relativeMusic: 0.6,
  relativeMinScore: 0.1,
  relativeRatio: 2,
  /** Pitch prior. */
  pitchConfidence: 0.85,
  pitchPenalty: 0.15,
  /** After a note an instrument can't play, it stays partly ruled out for this long (s)… */
  pitchMemorySeconds: 10,
  /** …with this multiplier. */
  pitchMemoryPenalty: 0.5,
  /** Sounding frames with the current instrument's evidence collapsed before it is dropped. */
  staleFrames: 10,
};

export class DetectionEngine {
  private cfg: EngineConfig;
  private activity: ActivityDetector;
  private smoothed = new Map<string, number>();
  private playing = false;
  private soundingStreak = 0;
  private firstSoundingTime: number | null = null;
  private lastSoundTime: number | null = null;
  private current: string | null = null;
  private candidate: string | null = null;
  private candidateStreak = 0;
  private candidateSince = 0;
  private staleStreak = 0;
  private ruledOutUntil = new Map<string, number>();
  private snapshot: EngineSnapshot;

  constructor(cfg: EngineConfig) {
    this.cfg = cfg;
    this.activity = new ActivityDetector({ sensitivity: cfg.sensitivity });
    this.snapshot = this.emptySnapshot(0);
  }

  configure(patch: Partial<EngineConfig>) {
    this.cfg = { ...this.cfg, ...patch };
    this.activity.sensitivity = this.cfg.sensitivity;
    const ids = new Set(this.cfg.instruments.map((i) => i.id));
    for (const k of [...this.smoothed.keys()]) if (!ids.has(k)) this.smoothed.delete(k);
  }

  get config(): Readonly<EngineConfig> {
    return this.cfg;
  }

  get state(): EngineSnapshot {
    return this.snapshot;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Processes one analysis frame and returns the events it triggered. */
  process(frame: EngineFrame): EngineEvent[] {
    const events: EngineEvent[] = [];
    const evidence = frame.scores ? this.applyPitchPrior(scoreInstruments(frame.scores, this.cfg.instruments), frame.pitch, frame.time) : null;
    const ranked = evidence ? rankInstruments(evidence) : [];
    const best = ranked[0]?.score ?? 0;

    // 1–2. Activity + verdict. The noise floor may only rise when the frame isn't musical.
    const looksMusical = evidence ? evidence.music >= ENGINE_CONSTANTS.musicThreshold || best >= this.cfg.minConfidence : false;
    const rawIdentified = evidence ? this.identifiedWith(ranked, evidence.music) : null;
    const act = this.activity.process(frame.levelDb, !looksMusical, frame.dt);
    let verdict: FrameVerdict;
    if (!act.active) verdict = "quiet";
    else if (!evidence) verdict = "sound";
    else if (this.cfg.ignoreSpeech && evidence.speech >= ENGINE_CONSTANTS.speechThreshold && evidence.speech > Math.max(evidence.music, best)) verdict = "speech";
    else if (this.cfg.ignoreLikelyRecordings && this.looksRecorded(evidence.recorded, ranked)) verdict = "recording";
    else if (looksMusical) verdict = "music";
    else verdict = "not_music";

    // 3. Smooth instrument evidence over musical frames.
    if (verdict === "music" && evidence) {
      const a = ENGINE_CONSTANTS.smoothing;
      for (const [id, score] of evidence.scores) {
        const prev = this.smoothed.get(id);
        this.smoothed.set(id, prev === undefined ? score : prev * (1 - a) + score * a);
      }
    }
    const smoothRanked = [...this.smoothed.entries()].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
    const music = evidence?.music ?? 0;

    // The current instrument goes stale when its evidence collapses for a while
    // (e.g. the piece moved to an instrument JamTime doesn't know).
    if (this.playing && this.current && !this.cfg.lockedInstrumentId && verdict === "music") {
      const sc = this.smoothed.get(this.current) ?? 0;
      this.staleStreak = sc < this.thresholdFor(this.current) * 0.5 && rawIdentified !== this.current ? this.staleStreak + 1 : 0;
    } else if (verdict !== "music") {
      // keep the streak while quiet
    } else {
      this.staleStreak = 0;
    }
    const stale = this.staleStreak >= ENGINE_CONSTANTS.staleFrames;

    const hasInstrument =
      this.cfg.lockedInstrumentId !== null ||
      rawIdentified !== null ||
      this.identifiedWith(smoothRanked, music) !== null ||
      (this.playing && this.current !== null && !stale);
    const sounding = verdict === "sound" || (verdict === "music" && (this.cfg.trackUnidentified || hasInstrument));

    // 4. State machine.
    if (sounding) {
      this.lastSoundTime = frame.time;
      if (this.soundingStreak === 0) this.firstSoundingTime = frame.time;
      this.soundingStreak++;
    } else {
      this.soundingStreak = 0;
    }

    if (!this.playing && sounding && this.soundingStreak >= ENGINE_CONSTANTS.startFrames) {
      this.playing = true;
      this.current = this.cfg.lockedInstrumentId ?? this.identifiedWith(smoothRanked, music) ?? rawIdentified;
      this.staleStreak = 0;
      this.candidate = null;
      this.candidateStreak = 0;
      events.push({
        type: "playing_started",
        time: this.firstSoundingTime ?? frame.time,
        instrumentId: this.current,
        confidence: this.confidenceOf(this.current, best),
      });
    } else if (this.playing && sounding) {
      const change = stale && !this.cfg.trackUnidentified ? null : this.updateInstrument(smoothRanked, music, frame.time, stale);
      if (change) events.push(change);
    } else if (this.playing && this.lastSoundTime !== null && frame.time - this.lastSoundTime > this.cfg.gracePeriodSeconds) {
      this.playing = false;
      events.push({ type: "playing_paused", time: this.lastSoundTime, instrumentId: this.current });
      this.candidate = null;
      this.candidateStreak = 0;
    }

    this.snapshot = {
      time: frame.time,
      playing: this.playing,
      verdict,
      levelDb: act.levelDb,
      noiseFloorDb: act.noiseFloorDb,
      thresholdDb: act.thresholdDb,
      instrumentId: this.playing ? this.current : (this.cfg.lockedInstrumentId ?? this.identifiedWith(smoothRanked, music)),
      confidence: this.confidenceOf(this.playing ? this.current : this.identifiedWith(smoothRanked, music), best),
      locked: this.cfg.lockedInstrumentId !== null,
      candidates: smoothRanked.slice(0, 4),
      music: evidence?.music ?? 0,
      speech: evidence?.speech ?? 0,
      recorded: evidence?.recorded ?? 0,
      topLabels: evidence?.topLabels ?? [],
      lastSoundTime: this.lastSoundTime,
    };
    return events;
  }

  /** Stops playing immediately (e.g. microphone turned off). */
  forcePause(): EngineEvent[] {
    if (!this.playing || this.lastSoundTime === null) {
      this.playing = false;
      return [];
    }
    this.playing = false;
    return [{ type: "playing_paused", time: this.lastSoundTime, instrumentId: this.current }];
  }

  /** Locks the instrument (manual selection). Returns a change event if playing. */
  lock(instrumentId: string | null, time: number): EngineEvent[] {
    this.cfg = { ...this.cfg, lockedInstrumentId: instrumentId };
    const target = instrumentId ?? this.identifiedWith(this.sortedSmoothed(), 0);
    if (this.playing && target !== this.current) {
      const from = this.current;
      this.current = target;
      return [{ type: "instrument_changed", time, from, to: target, confidence: this.confidenceOf(target, 0) }];
    }
    return [];
  }

  reset() {
    this.smoothed.clear();
    this.playing = false;
    this.soundingStreak = 0;
    this.lastSoundTime = null;
    this.current = null;
    this.candidate = null;
    this.candidateStreak = 0;
    this.staleStreak = 0;
    this.ruledOutUntil.clear();
    this.activity.reset();
  }

  /** Down-weights instruments that cannot produce the confidently detected pitch. */
  private applyPitchPrior(e: InstrumentEvidence, pitch: PitchEstimate | null | undefined, time: number): InstrumentEvidence {
    const C = ENGINE_CONSTANTS;
    const confident = pitch && pitch.confidence >= C.pitchConfidence;
    for (const [id, score] of e.scores) {
      const min = minPitchFor(id);
      if (confident && min !== undefined && pitch.hz < min) {
        e.scores.set(id, score * C.pitchPenalty);
        this.ruledOutUntil.set(id, time + C.pitchMemorySeconds);
      } else if ((this.ruledOutUntil.get(id) ?? 0) > time) {
        // A performer who just played below this instrument's range is probably not playing it.
        e.scores.set(id, score * C.pitchMemoryPenalty);
      }
    }
    return e;
  }

  private looksRecorded(recorded: number, ranked: { id: string; score: number }[]): boolean {
    const best = ranked[0]?.score ?? 0;
    if (recorded >= ENGINE_CONSTANTS.recordedThreshold && recorded > best) return true;
    return ranked.filter((r) => r.score >= ENGINE_CONSTANTS.ensembleScore).length >= ENGINE_CONSTANTS.ensembleCount;
  }

  private thresholdFor(id: string): number {
    return this.cfg.instruments.find((i) => i.id === id)?.minConfidence ?? this.cfg.minConfidence;
  }

  /**
   * An instrument is identified when its evidence clears its confidence
   * threshold, or — since YAMNet's per-class probabilities are often modest
   * for synthetic or distant sources — when "Music" is strong and it is a
   * clear winner (≥ 2× the runner-up).
   */
  private identifiedWith(ranked: { id: string; score: number }[], music: number): string | null {
    const top = ranked[0];
    if (!top) return null;
    const thr = this.thresholdFor(top.id);
    if (top.score >= thr) return top.id;
    const second = ranked[1]?.score ?? 0;
    const C = ENGINE_CONSTANTS;
    if (music >= C.relativeMusic && top.score >= Math.max(C.relativeMinScore, thr * 0.5) && top.score >= C.relativeRatio * second) return top.id;
    return null;
  }

  private sortedSmoothed() {
    return [...this.smoothed.entries()].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
  }

  private confidenceOf(id: string | null, fallback: number): number {
    if (id === null) return Math.min(1, fallback);
    return Math.min(1, this.smoothed.get(id) ?? fallback);
  }

  private updateInstrument(ranked: { id: string; score: number }[], music: number, time: number, stale: boolean): EngineEvent | null {
    if (this.cfg.lockedInstrumentId) return null;
    if (stale && this.current !== null) {
      // Only reached when unidentified music is tracked: hand over to "unidentified".
      const from = this.current;
      this.current = null;
      this.staleStreak = 0;
      return { type: "instrument_changed", time, from, to: null, confidence: 0 };
    }
    const cand = this.identifiedWith(ranked, music);
    // Uncertain frames keep the current instrument (sticky), they never flip to "unidentified".
    if (cand === null || cand === this.current) {
      this.candidate = null;
      this.candidateStreak = 0;
      return null;
    }
    if (cand !== this.candidate) {
      this.candidate = cand;
      this.candidateStreak = 0;
      this.candidateSince = time;
    }
    this.candidateStreak++;
    const curScore = this.current ? (this.smoothed.get(this.current) ?? 0) : 0;
    const candScore = this.smoothed.get(cand) ?? 0;
    const needed = this.current === null ? ENGINE_CONSTANTS.identifyFrames : ENGINE_CONSTANTS.switchFrames;
    if (this.candidateStreak >= needed && candScore > curScore + ENGINE_CONSTANTS.switchMargin) {
      const from = this.current;
      this.current = cand;
      this.candidate = null;
      this.candidateStreak = 0;
      return { type: "instrument_changed", time: this.candidateSince, from, to: cand, confidence: candScore };
    }
    return null;
  }

  private emptySnapshot(time: number): EngineSnapshot {
    return {
      time,
      playing: false,
      verdict: "quiet",
      levelDb: -100,
      noiseFloorDb: -100,
      thresholdDb: -60,
      instrumentId: null,
      confidence: 0,
      locked: false,
      candidates: [],
      music: 0,
      speech: 0,
      recorded: 0,
      topLabels: [],
      lastSoundTime: null,
    };
  }
}
