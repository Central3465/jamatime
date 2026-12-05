import { describe, expect, it } from "vitest";
import { DetectionEngine, type EngineEvent } from "../src/audio/engine";
import { builtinInstrumentRecords } from "../src/core/instruments";

const instruments = builtinInstrumentRecords(0);
const cfg = {
  instruments,
  minConfidence: 0.2,
  gracePeriodSeconds: 6,
  sensitivity: 0.5,
  ignoreSpeech: true,
  ignoreLikelyRecordings: true,
  trackUnidentified: false,
  lockedInstrumentId: null,
};

const scores = (o: Record<string, number>) => new Map(Object.entries(o));
const FLUTE = scores({ Music: 0.9, "Musical instrument": 0.6, Flute: 0.7, "Wind instrument, woodwind instrument": 0.5 });
const PIANO = scores({ Music: 0.95, "Musical instrument": 0.5, Piano: 0.8, "Keyboard (musical)": 0.6 });
const SPEECH = scores({ Speech: 0.9, Music: 0.05 });
const NOISE = scores({ "Mechanical fan": 0.4, Music: 0.02 });
const RECORDING = scores({ Music: 0.95, "Pop music": 0.6, Singing: 0.5, Guitar: 0.3, Piano: 0.25 });

/** Runs the engine over `secs` seconds of frames every 0.5 s. */
function feed(engine: DetectionEngine, t0: number, secs: number, levelDb: number, s: Map<string, number> | null) {
  const events: EngineEvent[] = [];
  for (let t = t0; t < t0 + secs; t += 0.5) events.push(...engine.process({ time: t, levelDb, scores: s, dt: 0.5 }));
  return events;
}

const T = 1_760_000_000;

describe("DetectionEngine", () => {
  it("stays idle in a quiet room", () => {
    const e = new DetectionEngine(cfg);
    expect(feed(e, T, 30, -75, null)).toEqual([]);
    expect(e.state.verdict).toBe("quiet");
  });

  it("starts, identifies the instrument and pauses after the grace period", () => {
    const e = new DetectionEngine(cfg);
    feed(e, T, 5, -75, null); // learn the room
    const ev = feed(e, T + 5, 20, -25, FLUTE);
    expect(ev[0]).toMatchObject({ type: "playing_started", instrumentId: "flute", time: T + 5 });
    // A 3 s rest (shorter than grace) does not pause.
    expect(feed(e, T + 25, 3, -75, null)).toEqual([]);
    feed(e, T + 28, 4, -25, FLUTE);
    const stop = feed(e, T + 32, 10, -75, null);
    expect(stop).toEqual([{ type: "playing_paused", time: T + 31.5, instrumentId: "flute" }]);
  });

  it("switches instruments only after sustained evidence", () => {
    const e = new DetectionEngine(cfg);
    feed(e, T, 5, -75, null);
    feed(e, T + 5, 20, -25, FLUTE);
    // One ambiguous frame of piano must not flip the instrument.
    expect(feed(e, T + 25, 0.5, -25, PIANO)).toEqual([]);
    feed(e, T + 25.5, 5, -25, FLUTE);
    const ev = feed(e, T + 30.5, 10, -25, PIANO);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "instrument_changed", from: "flute", to: "piano" });
  });

  it("does not track speech, non-musical noise or likely recordings", () => {
    for (const s of [SPEECH, NOISE, RECORDING]) {
      const e = new DetectionEngine(cfg);
      feed(e, T, 5, -75, null);
      expect(feed(e, T + 5, 20, -25, s)).toEqual([]);
    }
  });

  it("tracks a recording when the filter is disabled", () => {
    const e = new DetectionEngine({ ...cfg, ignoreLikelyRecordings: false });
    feed(e, T, 5, -75, null);
    expect(feed(e, T + 5, 5, -25, RECORDING)[0]?.type).toBe("playing_started");
  });

  it("ignores disabled instruments unless unidentified music is tracked", () => {
    const only = instruments.filter((i) => i.id !== "piano");
    const e = new DetectionEngine({ ...cfg, instruments: only });
    feed(e, T, 5, -75, null);
    expect(feed(e, T + 5, 5, -25, PIANO)).toEqual([]);
    const e2 = new DetectionEngine({ ...cfg, instruments: only, trackUnidentified: true });
    feed(e2, T, 5, -75, null);
    const ev = feed(e2, T + 5, 5, -25, PIANO);
    expect(ev[0]).toMatchObject({ type: "playing_started", instrumentId: null });
  });

  it("identifies a clear winner with modest absolute scores (e.g. drum machines)", () => {
    const e = new DetectionEngine(cfg);
    feed(e, T, 5, -75, null);
    const ev = feed(e, T + 5, 5, -25, scores({ Music: 0.99, "Drum machine": 0.15, "Drum kit": 0.11 }));
    expect(ev[0]).toMatchObject({ type: "playing_started", instrumentId: "drums" });
  });

  it("drops a stale instrument instead of crediting it forever", () => {
    const e = new DetectionEngine(cfg);
    feed(e, T, 5, -75, null);
    feed(e, T + 5, 10, -25, FLUTE);
    // Music continues but nothing identifiable (e.g. a synth): playing pauses.
    const ev = feed(e, T + 15, 20, -25, scores({ Music: 0.98, Synthesizer: 0.3 }));
    expect(ev.map((x) => x.type)).toEqual(["playing_paused"]);
  });

  it("applies the pitch-range prior (no violin below G3)", () => {
    const e = new DetectionEngine(cfg);
    feed(e, T, 5, -75, null);
    const ambiguous = scores({ Music: 0.95, "Violin, fiddle": 0.6, Cello: 0.4, "Bowed string instrument": 0.7 });
    const ev: EngineEvent[] = [];
    for (let t = T + 5; t < T + 15; t += 0.5) ev.push(...e.process({ time: t, levelDb: -25, scores: ambiguous, dt: 0.5, pitch: { hz: 98, confidence: 0.95 } }));
    expect(ev[0]).toMatchObject({ type: "playing_started", instrumentId: "cello" });
  });

  it("honours a locked instrument", () => {
    const e = new DetectionEngine({ ...cfg, lockedInstrumentId: "saxophone" });
    feed(e, T, 5, -75, null);
    const ev = feed(e, T + 5, 10, -25, PIANO);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "playing_started", instrumentId: "saxophone" });
  });

  it("adapts the noise floor to a steady non-musical noise source", () => {
    const e = new DetectionEngine(cfg);
    feed(e, T, 5, -75, null);
    feed(e, T + 5, 120, -40, NOISE); // fan switched on
    expect(e.state.verdict).toBe("quiet");
  });
});

import { estimatePitch } from "../src/audio/pitch";
describe("estimatePitch", () => {
  it("finds the fundamental of a harmonic tone", () => {
    const sr = 16000;
    const x = new Float32Array(15600);
    for (let i = 0; i < x.length; i++) {
      const t = i / sr;
      x[i] = 0.5 * Math.sin(2 * Math.PI * 130.8 * t) + 0.3 * Math.sin(2 * Math.PI * 261.6 * t) + 0.2 * Math.sin(2 * Math.PI * 392.4 * t);
    }
    const p = estimatePitch(x, sr)!;
    expect(p.hz).toBeGreaterThan(128);
    expect(p.hz).toBeLessThan(134);
    expect(p.confidence).toBeGreaterThan(0.85);
  });
  it("reports low confidence for noise", () => {
    const x = new Float32Array(15600).map(() => Math.random() * 2 - 1);
    expect(estimatePitch(x, 16000)!.confidence).toBeLessThan(0.85);
  });
});
