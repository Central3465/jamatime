# Detector evaluation

Measures the *real* JamTime detection pipeline — the same `YamnetClassifier`
(MediaPipe WASM), `DetectionEngine`, `PracticeTracker` and SQLite store the app
uses — on audio files instead of a live microphone, inside headless Chromium.

```bash
node eval/fetch-samples.mjs eval/data/samples   # downloads ~170 real recordings (see sources)
node eval/build-clips.mjs eval/data/samples eval/data/clips
npm run eval:model                              # writes eval/results/report.md
npm run eval:model -- --only=cello              # a subset
```

## Data sources

| what | source | licence |
|---|---|---|
| Single-note recordings of flute, piano, violin, cello, saxophone, trumpet, guitars, clarinet | [nbrosowsky/tonejs-instruments](https://github.com/nbrosowsky/tonejs-instruments) (VSCO2 / Philharmonia-derived samples) | CC-BY 3.0 |
| Drum one-shots for six kits (acoustic and drum machines) | [Tonejs/audio](https://github.com/Tonejs/audio) `drum-samples/` | MIT |
| Solo trumpet phrase, speech, two produced tracks | [librosa/data](https://github.com/librosa/data) example audio | CC-BY / CC0 (see that repo) |

## How clips are built

* **Melodic instruments**: 25 s of randomly ordered real notes (0.6–1.6 s each,
  occasional rests), 3 s of quiet room tone first, low pink-noise room floor.
* **Drums**: a 100 bpm rock beat assembled from each kit's real one-shots.
* **Switching**: flute 30 s → piano 20 s → flute 15 s; violin → guitar.
* **Noisy room**: piano with loud pink noise (~15 dB SNR).
* **Negatives**: speech, loud pink noise, silence, two produced music tracks.
* **Out-of-catalogue**: clarinet (should ideally not be tracked).

## Caveats — read before trusting the numbers

* Note-sequence clips are **not** real practice: real rooms, real microphones,
  scales played legato and expressive playing will be harder. Treat these as a
  regression suite, not an accuracy claim.
* The engine's thresholds were tuned on this set, so it is optimistic.
* Known weaknesses (from the results): instruments outside the catalogue are
  attributed to the closest one (clarinet → saxophone/flute); produced music
  with a prominent bass guitar can be tracked as guitar; high cello notes can
  briefly read as violin.
