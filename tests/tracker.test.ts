import { beforeEach, describe, expect, it } from "vitest";
import { DetectionEngine, type EngineEvent } from "../src/audio/engine";
import { builtinInstrumentRecords } from "../src/core/instruments";
import { DEFAULT_SETTINGS } from "../src/core/settings";
import { openSqlJs } from "../src/db/drivers/sqljs";
import { Store } from "../src/db/store";
import { PracticeTracker } from "../src/tracking/tracker";

const scores = (o: Record<string, number>) => new Map(Object.entries(o));
const FLUTE = scores({ Music: 0.9, Flute: 0.7 });
const PIANO = scores({ Music: 0.95, Piano: 0.8 });

let clock = 0;
let store: Store;
let engine: DetectionEngine;
let tracker: PracticeTracker;

function makeTracker() {
  return new PracticeTracker({ store, settings: DEFAULT_SETTINGS, detector: "test", device: "d", platform: "p", now: () => clock });
}

beforeEach(async () => {
  clock = Math.floor(Date.now() / 1000) - 6 * 3600;
  store = await Store.open(await openSqlJs());
  engine = new DetectionEngine({
    instruments: builtinInstrumentRecords(0),
    minConfidence: 0.2,
    gracePeriodSeconds: 6,
    sensitivity: 0.5,
    ignoreSpeech: true,
    ignoreLikelyRecordings: true,
    trackUnidentified: false,
    lockedInstrumentId: null,
  });
  tracker = makeTracker();
  await tracker.start();
});

/** Simulates `secs` seconds of microphone input. */
async function play(secs: number, s: Map<string, number> | null, levelDb = -25) {
  for (let i = 0; i < secs * 2; i++) {
    clock += 0.5;
    const ev = engine.process({ time: clock, levelDb, scores: s, dt: 0.5 });
    await tracker.onFrame(ev, engine.state);
  }
}
const silence = (secs: number) => play(secs, null, -80);

describe("PracticeTracker end-to-end (engine → heartbeats → SQLite → sessions)", () => {
  it("records flute 30 min → piano 20 min → flute as one session with three segments", async () => {
    await silence(3);
    await play(30 * 60, FLUTE);
    await play(20 * 60, PIANO);
    await play(10 * 60, FLUTE);
    await silence(10);
    expect(tracker.state.status).toBe("paused");
    await tracker.stop();

    const [session] = await store.listSessions();
    expect(session.segments.map((s) => s.instrumentId)).toEqual(["flute", "piano", "flute"]);
    const by = Object.fromEntries(session.segments.map((s, i) => [`${i}:${s.instrumentId}`, s.durationSeconds]));
    // Each boundary costs at most the switch hysteresis (~2 s) of attribution.
    expect(by["0:flute"]).toBeGreaterThan(30 * 60 - 5);
    expect(by["1:piano"]).toBeGreaterThan(20 * 60 - 5);
    expect(session.durationSeconds).toBeGreaterThan(60 * 60 - 3);
    expect(session.durationSeconds).toBeLessThanOrEqual(60 * 60);
    expect(session.primaryInstrumentId).toBe("flute");
  });

  it("does not count pauses longer than the grace period, but keeps one session", async () => {
    await silence(3);
    await play(120, FLUTE);
    await silence(90); // break
    await play(60, FLUTE);
    await tracker.stop();
    const sessions = await store.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].durationSeconds).toBeGreaterThan(175);
    expect(sessions[0].durationSeconds).toBeLessThan(181);
  });

  it("starts a new session after the session gap", async () => {
    await silence(3);
    await play(60, PIANO);
    await silence(6 * 60);
    await play(60, PIANO);
    await tracker.stop();
    expect(await store.listSessions()).toHaveLength(2);
  });

  it("recovers after a crash: resumes a recent session without counting the downtime", async () => {
    await silence(3);
    await play(120, FLUTE);
    // "Crash": the tracker vanishes without stop(). Heartbeats were flushed each frame.
    clock += 60;
    engine.reset();
    tracker = makeTracker();
    await tracker.start();
    await silence(3);
    await play(60, FLUTE);
    await tracker.stop();
    const sessions = await store.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].durationSeconds).toBeGreaterThan(170);
    expect(sessions[0].durationSeconds).toBeLessThan(181);
  });

  it("finalises stale sessions on recovery", async () => {
    await silence(3);
    await play(120, FLUTE);
    clock += 3600;
    tracker = makeTracker();
    await tracker.recover();
    const [s] = await store.listSessions();
    expect(s.status).toBe("completed");
    // A crash loses at most one heartbeat interval (5 s) of the final stretch.
    expect(s.durationSeconds).toBeGreaterThanOrEqual(115);
  });

  it("applies a live correction to the current segment", async () => {
    await silence(3);
    await play(60, FLUTE);
    await tracker.correctCurrentSegment("saxophone");
    await play(30, FLUTE);
    await tracker.stop();
    const [s] = await store.listSessions();
    expect(s.segments[0].instrumentId).toBe("saxophone");
  });

  it("locks the instrument mid-session", async () => {
    await silence(3);
    await play(60, PIANO);
    const ev: EngineEvent[] = engine.lock("drums", clock);
    await tracker.lockInstrument("drums", ev);
    await play(60, PIANO);
    await tracker.stop();
    const [s] = await store.listSessions();
    expect(s.segments.map((g) => g.instrumentId)).toEqual(["piano", "drums"]);
    expect(s.source).toBe("mixed");
  });
});
