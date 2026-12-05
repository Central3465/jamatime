// Builds evaluation clips (16 kHz mono WAV) from real instrument recordings.
//
//   node eval/fetch-samples.mjs eval/data/samples
//   node eval/build-clips.mjs eval/data/samples eval/data/clips
//
// Melodic instruments: random sequences of real recorded notes (0.6–1.6 s each,
// with occasional rests) — a crude stand-in for practising scales/exercises.
// Drums: a rock beat assembled from each kit's real one-shots.
// Every clip starts with 3 s of quiet "room tone" and has room noise mixed in.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const [src = "eval/data/samples", out = "eval/data/clips"] = process.argv.slice(2);
const SR = 16000;
mkdirSync(out, { recursive: true });

let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

function decode(file) {
  const buf = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice();
}

function pinkNoise(n, amp) {
  const o = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = rand() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
    o[i] = (b0 + b1 + b2 + w * 0.1848) * amp * 0.25;
  }
  return o;
}

function normalize(x, peakDb = -6) {
  let p = 0;
  for (const v of x) p = Math.max(p, Math.abs(v));
  const g = p > 0 ? 10 ** (peakDb / 20) / p : 1;
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const o = new Float32Array(n);
  let off = 0;
  for (const p of parts) { o.set(p, off); off += p.length; }
  return o;
}

function withRoom(x, { leadSeconds = 3, noiseDb = -58 } = {}) {
  const lead = new Float32Array(leadSeconds * SR);
  const y = concat([lead, x, new Float32Array(SR * 8)]);
  const noise = pinkNoise(y.length, 10 ** (noiseDb / 20));
  for (let i = 0; i < y.length; i++) y[i] += noise[i];
  return y;
}

function note(samples, dur) {
  const n = Math.min(samples.length, Math.round(dur * SR));
  const o = samples.slice(0, n);
  const fade = Math.min(800, n >> 2);
  for (let i = 0; i < fade; i++) o[n - 1 - i] *= i / fade;
  return o;
}

function phrase(noteFiles, seconds) {
  const decoded = noteFiles.map(decode).map((x) => normalize(x, -8));
  const parts = [];
  let t = 0;
  while (t < seconds) {
    const s = decoded[Math.floor(rand() * decoded.length)];
    const d = 0.6 + rand() * 1.0;
    parts.push(note(s, d));
    t += d;
    if (rand() < 0.12) { const r = 0.3 + rand() * 0.6; parts.push(new Float32Array(Math.round(r * SR))); t += r; }
  }
  return concat(parts);
}

function drumBeat(dir, kit, seconds, bpm = 100) {
  const load = (p) => { const f = join(dir, `${kit}-${p}.mp3`); return existsSync(f) ? normalize(decode(f), -6) : null; };
  const kick = load("kick"), snare = load("snare"), hat = load("hihat"), tom = load("tom1");
  const n = Math.round(seconds * SR);
  const o = new Float32Array(n + SR);
  const eighth = Math.round((60 / bpm / 2) * SR);
  const add = (s, at, g = 1) => { if (!s) return; for (let i = 0; i < s.length && at + i < o.length; i++) o[at + i] += s[i] * g; };
  for (let step = 0, at = 0; at < n; step++, at += eighth) {
    const beat = step % 8;
    add(hat, at, 0.5);
    if (beat === 0 || beat === 4 || beat === 5) add(kick, at);
    if (beat === 2 || beat === 6) add(snare, at);
    if (step % 32 === 31) add(tom, at, 0.9);
  }
  return normalize(o.subarray(0, n), -6);
}

function writeWav(file, x) {
  const n = x.length;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  writeFileSync(file, b);
}

const files = (d) => (existsSync(join(src, d)) ? readdirSync(join(src, d)).filter((f) => f.endsWith(".mp3")).map((f) => join(src, d, f)) : []);
const manifest = [];
const emit = (name, x, meta) => { writeWav(join(out, `${name}.wav`), withRoom(x, meta.room)); manifest.push({ file: `${name}.wav`, ...meta, room: undefined }); };

// Melodic instruments: two different 25 s phrases each.
const melodic = { flute: ["flute"], piano: ["piano"], violin: ["violin"], cello: ["cello"], saxophone: ["saxophone"], trumpet: ["trumpet"], guitar: ["guitar-acoustic", "guitar-electric", "guitar-nylon"] };
for (const [inst, dirs] of Object.entries(melodic)) {
  const pool = dirs.flatMap(files);
  if (!pool.length) continue;
  for (let k = 0; k < 2; k++) emit(`${inst}-${k + 1}`, phrase(pool, 25), { kind: "instrument", expected: inst, segments: [{ instrument: inst, seconds: 25 }] });
}
// Out-of-catalogue instrument: clarinet should not be confidently mislabelled.
if (files("clarinet").length) emit("clarinet-1", phrase(files("clarinet"), 20), { kind: "other-instrument", expected: null });

// Drums: one clip per kit.
for (const kit of ["acoustic-kit", "Kit3", "Kit8", "breakbeat13", "Stark", "LINN"]) {
  if (!existsSync(join(src, "drums", `${kit}-kick.mp3`))) continue;
  emit(`drums-${kit}`, drumBeat(join(src, "drums"), kit, 25), { kind: "instrument", expected: "drums", segments: [{ instrument: "drums", seconds: 25 }] });
}

// The README scenario: flute → piano → flute (shortened 30/20/15 s).
if (files("flute").length && files("piano").length) {
  emit("switch-flute-piano-flute", concat([phrase(files("flute"), 30), phrase(files("piano"), 20), phrase(files("flute"), 15)]), {
    kind: "switch", expected: "flute", segments: [{ instrument: "flute", seconds: 30 }, { instrument: "piano", seconds: 20 }, { instrument: "flute", seconds: 15 }],
  });
}
if (files("violin").length && files("guitar-acoustic").length) {
  emit("switch-violin-guitar", concat([phrase(files("violin"), 20), phrase(files("guitar-acoustic"), 20)]), {
    kind: "switch", expected: "violin", segments: [{ instrument: "violin", seconds: 20 }, { instrument: "guitar", seconds: 20 }],
  });
}

// Noisy room: piano with loud pink noise (≈ 15 dB SNR).
if (files("piano").length) emit("piano-noisy-room", phrase(files("piano"), 25), { kind: "instrument", expected: "piano", room: { noiseDb: -30 }, segments: [{ instrument: "piano", seconds: 25 }] });

// Real performances (librosa example data, CC licensed).
const other = (f) => join(src, "other", f);
const trim = (x, s) => x.subarray(0, Math.min(x.length, s * SR));
if (existsSync(other("sorohanro_-_solo-trumpet-06.ogg"))) emit("real-trumpet-solo", normalize(trim(decode(other("sorohanro_-_solo-trumpet-06.ogg")), 30)), { kind: "real", expected: "trumpet", note: "5.3 s solo phrase" });

// Negatives: should not be tracked as practice.
if (existsSync(other("198-209-0000.hq.ogg"))) emit("neg-speech", normalize(trim(decode(other("198-209-0000.hq.ogg")), 25), -10), { kind: "negative", expected: null });
emit("neg-loud-noise", normalize(pinkNoise(25 * SR, 1), -12), { kind: "negative", expected: null });
emit("neg-silence", new Float32Array(25 * SR), { kind: "negative", expected: null });
if (existsSync(other("Kevin_MacLeod_-_Vibe_Ace.ogg"))) emit("recording-vibe-ace", normalize(trim(decode(other("Kevin_MacLeod_-_Vibe_Ace.ogg")), 30)), { kind: "recording", expected: null });
if (existsSync(other("admiralbob77_-_Choice_-_Drum-bass.ogg"))) emit("recording-drum-bass", normalize(trim(decode(other("admiralbob77_-_Choice_-_Drum-bass.ogg")), 30)), { kind: "recording", expected: null });

writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`wrote ${manifest.length} clips to ${out}`);
