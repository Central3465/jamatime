/**
 * In-browser evaluation of JamTime's real detection pipeline:
 *   WAV clip → sliding 0.975 s windows (0.5 s hop) → YamnetClassifier (MediaPipe WASM)
 *   → DetectionEngine → PracticeTracker → SQLite (sql.js, in memory) → sessions.
 * Only the microphone is replaced by a file. Results land on window.__EVAL__.
 */
import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { rmsDb } from "../src/audio/activity";
import { DetectionEngine } from "../src/audio/engine";
import { averageLabelScores, rankInstruments, scoreInstruments } from "../src/audio/instrument-scoring";
import { estimatePitch } from "../src/audio/pitch";
import { YamnetClassifier, YAMNET_SAMPLE_RATE, YAMNET_WINDOW } from "../src/audio/yamnet";
import { builtinInstrumentRecords } from "../src/core/instruments";
import { DEFAULT_SETTINGS } from "../src/core/settings";
import { openSqlJs } from "../src/db/drivers/sqljs";
import { Store } from "../src/db/store";
import { PracticeTracker } from "../src/tracking/tracker";

interface ClipMeta {
  file: string;
  kind: string;
  expected: string | null;
  segments?: { instrument: string; seconds: number }[];
}

const log = (s: string) => {
  const el = document.getElementById("log")!;
  el.textContent = (el.textContent === "loading…" ? "" : el.textContent) + s + "\n";
};

function parseWav(buf: ArrayBuffer): Float32Array {
  const v = new DataView(buf);
  let off = 12;
  while (off < v.byteLength) {
    const id = String.fromCharCode(v.getUint8(off), v.getUint8(off + 1), v.getUint8(off + 2), v.getUint8(off + 3));
    const size = v.getUint32(off + 4, true);
    if (id === "data") {
      const n = size / 2;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = v.getInt16(off + 8 + i * 2, true) / 32768;
      return out;
    }
    off += 8 + size;
  }
  throw new Error("no data chunk");
}

async function run() {
  const params = new URLSearchParams(location.search);
  const only = params.get("only");
  const classifier = new YamnetClassifier({ baseUrl: "/" });
  const t0 = performance.now();
  await classifier.load();
  log(`model loaded in ${Math.round(performance.now() - t0)} ms`);
  const manifest: ClipMeta[] = await (await fetch("/eval/data/clips/manifest.json")).json();
  const instruments = builtinInstrumentRecords(0);
  const results = [];
  let inferenceMs = 0;
  let inferences = 0;

  for (const clip of manifest) {
    if (only && !clip.file.includes(only)) continue;
    const samples = parseWav(await (await fetch(`/eval/data/clips/${clip.file}`)).arrayBuffer());
    const store = await Store.open(await openSqlJs({ wasmUrl: sqlWasmUrl }));
    const T0 = Math.floor(Date.now() / 1000) - 7200;
    let clock = T0;
    const engine = new DetectionEngine({
      instruments,
      minConfidence: DEFAULT_SETTINGS.minConfidence,
      gracePeriodSeconds: DEFAULT_SETTINGS.gracePeriodSeconds,
      sensitivity: DEFAULT_SETTINGS.sensitivity,
      ignoreSpeech: true,
      ignoreLikelyRecordings: true,
      trackUnidentified: DEFAULT_SETTINGS.trackUnidentified,
      lockedInstrumentId: null,
    });
    const tracker = new PracticeTracker({ store, settings: DEFAULT_SETTINGS, detector: classifier.id, device: "eval", platform: "eval", now: () => clock });
    await tracker.start();

    const hop = YAMNET_SAMPLE_RATE / 2;
    const frames = [];
    const rawTop: Record<string, number> = {};
    let loudFrames = 0;
    let rawCorrect = 0;
    for (let end = YAMNET_WINDOW; end <= samples.length; end += hop) {
      const win = samples.subarray(end - YAMNET_WINDOW, end);
      const ts = performance.now();
      const scores = averageLabelScores(classifier.classify(win));
      inferenceMs += performance.now() - ts;
      inferences++;
      clock = T0 + end / YAMNET_SAMPLE_RATE;
      const levelDb = rmsDb(win, win.length - hop, win.length);
      const pitch = estimatePitch(win, YAMNET_SAMPLE_RATE);
      const events = engine.process({ time: clock, levelDb, scores, dt: 0.5, pitch });
      await tracker.onFrame(events, engine.state);
      const ranked = rankInstruments(scoreInstruments(scores, instruments));
      const st = engine.state;
      if (st.verdict !== "quiet") {
        loudFrames++;
        rawTop[ranked[0].id] = (rawTop[ranked[0].id] ?? 0) + 1;
        // Expected instrument at this moment (for switch clips use the segment timeline).
        let expectedNow = clip.expected;
        if (clip.segments) {
          let acc = 3; // lead-in seconds
          const t = end / YAMNET_SAMPLE_RATE;
          for (const s of clip.segments) { if (t >= acc && t < acc + s.seconds) { expectedNow = s.instrument; break; } acc += s.seconds; }
        }
        if (expectedNow && ranked[0].id === expectedNow) rawCorrect++;
      }
      frames.push({ t: +(end / YAMNET_SAMPLE_RATE).toFixed(2), v: st.verdict, i: st.instrumentId, c: +st.confidence.toFixed(2), top: st.topLabels.slice(0, 3).map((l) => `${l.label}:${l.score.toFixed(2)}`).join(", ") });
    }
    // Let the grace period elapse, then stop.
    for (let i = 0; i < 20; i++) {
      clock += 0.5;
      await tracker.onFrame(engine.process({ time: clock, levelDb: -100, scores: null, dt: 0.5 }), engine.state);
    }
    await tracker.stop();
    const sessions = await store.listSessions();
    const tracked: Record<string, number> = {};
    const timeline: string[] = [];
    for (const s of sessions) for (const g of s.segments) {
      const k = g.instrumentId ?? "unidentified";
      tracked[k] = (tracked[k] ?? 0) + g.durationSeconds;
      timeline.push(`${k} ${g.durationSeconds.toFixed(1)}s`);
    }
    const verdicts: Record<string, number> = {};
    for (const f of frames) verdicts[f.v] = (verdicts[f.v] ?? 0) + 1;
    const r = { ...clip, frames: frames.length, loudFrames, rawTopAccuracy: loudFrames && clip.expected ? rawCorrect / loudFrames : null, rawTop, verdicts, tracked, timeline, frameLog: frames };
    results.push(r);
    log(`${clip.file.padEnd(32)} expected=${String(clip.expected).padEnd(10)} tracked=${JSON.stringify(Object.fromEntries(Object.entries(tracked).map(([k, v]) => [k, Math.round(v)])))} rawTop1=${r.rawTopAccuracy?.toFixed(2) ?? "-"}`);
  }
  (window as unknown as { __EVAL__: unknown }).__EVAL__ = { results, avgInferenceMs: inferenceMs / Math.max(1, inferences), userAgent: navigator.userAgent };
  log(`done; mean inference ${(inferenceMs / Math.max(1, inferences)).toFixed(1)} ms/window`);
}

run().catch((e) => {
  log(`ERROR ${e?.stack ?? e}`);
  (window as unknown as { __EVAL__: unknown }).__EVAL__ = { error: String(e) };
});
