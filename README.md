# JamTime

**Your musical journey, automatically tracked.**

JamTime is Hackatime for musicians. Turn on the microphone, play, and JamTime
works out *that* you are practising and *which instrument* you are playing —
flute, piano, violin, guitar, drums, saxophone, trumpet or cello — and records
it as practice sessions, with goals, streaks and analytics. Switch from flute to
piano and back, and the session shows exactly that.

It is local-first and private: audio is analysed on your device in one-second
windows held only in memory. Nothing is recorded, nothing is uploaded, there is
no account and no server.

## Status

| area | state |
|---|---|
| Microphone capture, activity detection, instrument classification (YAMNet, on-device) | ✅ working, tested end-to-end in Chromium with a fake mic device |
| Heartbeats → sessions → segments (switching, pauses, crash recovery, dedupe) | ✅ working, unit + integration tested on real SQLite |
| Dashboard, live view, history (filter/edit/notes/manual sessions), analytics, instruments, goals, settings, export/import | ✅ working in the browser (see `e2e/screenshots/`) |
| Web / PWA (sql.js + IndexedDB, offline service worker) | ✅ built and tested |
| Desktop (Tauri 2, native SQLite via rusqlite) | 🟡 builds and boots on Linux (under Xvfb): native DB created, migrated and seeded. Microphone inside WebKitGTK not yet tested (no audio device here); macOS/Windows not built |
| Mobile (Capacitor, native SQLite) | 🟡 Android project generates with mic permissions; not built (no Android SDK / Xcode here) |
| Accounts, cloud sync, public profiles | ⏳ not built — schema is sync-ready (UUIDs, `updated_at`, tombstones) |

## Quick start

```bash
npm install            # also copies the MediaPipe WASM runtime into public/
npm run dev            # http://localhost:5173
npm test               # unit + integration tests (Vitest)
npm run build && npm run e2e     # full-app test with a fake microphone
```

The YAMNet model (`public/models/yamnet.tflite`, 4 MB, Apache-2.0, Google) is
committed; `npm run fetch-model -- --force` re-downloads it.

Desktop: `npm run tauri dev` (Linux needs `libwebkit2gtk-4.1-dev`, see the Tauri prerequisites).
Mobile: `npm run build && node scripts/cap-setup.mjs android` (or `ios`), then open the project in Android Studio / Xcode.

## How detection works

YAMNet (MobileNet, trained on AudioSet's 521 classes, including all eight
instruments) runs via MediaPipe Tasks Audio in WebAssembly, every 0.5 s, on the
last 0.975 s of audio (≈5 ms per inference on a laptop CPU). On top of it,
JamTime's `DetectionEngine` adds:

* an adaptive noise floor + configurable sensitivity for activity detection;
* speech, noise and "likely recording" rejection;
* a pitch-range prior (YIN): a violin cannot play below G3, so a low note rules it out;
* smoothing, hysteresis (≈2 s to switch instrument) and a grace period between notes;
* only *enabled* instruments can be detected; unidentified music is ignored unless you opt in.

You can always correct it live ("relabel current section", "lock instrument")
or afterwards (edit any session).

### Measured accuracy

`npm run eval:model` runs the real pipeline on clips built from real recordings
(see [`eval/README.md`](eval/README.md) and the full table in
[`eval/results/report.md`](eval/results/report.md)). Current result: **28 of 30
clips correct** — all eight instruments, six drum kits (acoustic and drum
machines), flute→piano→flute and violin→guitar switching, a noisy room, and
rejection of speech, noise, silence and one produced track. Failures: a
clarinet (not in the catalogue) is tracked as saxophone, and a drum-and-bass
track is tracked as guitar.

These clips are sequences of isolated notes, not real practice sessions, and
the thresholds were tuned on them — expect lower accuracy with real rooms and
microphones. Similar-sounding instruments (violin/cello high register,
flute/clarinet/sax) are the hardest cases.

## Known limitations

* **Background music** that features an enabled instrument (e.g. a piano
  recording) cannot be reliably told apart from live playing; the
  "ignore likely recordings" filter catches produced/multi-instrument music but
  not solo recordings. Disable instruments you don't play.
* **Several people playing** at once is tracked as one instrument (the dominant one).
* **Browsers stop the microphone** when the tab is closed and may throttle
  background tabs; the desktop/mobile apps are better for long sessions.
* On **iOS**, WKWebView requires the app to be in the foreground to capture audio.
* A crash loses at most one heartbeat interval (5 s) of the final stretch.

## Docs

* [Architecture](docs/ARCHITECTURE.md) — how JamTime adapts Hackatime's heartbeat model, the detection pipeline, storage per platform.
* [Evaluation](eval/README.md)

## Licence

MIT. YAMNet model: Apache-2.0 (Google). MediaPipe: Apache-2.0.
