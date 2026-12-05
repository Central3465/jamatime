# JamTime architecture

JamTime is "Hackatime for musicians": a heartbeat-based activity tracker whose
activity source is a microphone instead of an editor plugin. It is local-first:
there is no server; everything below runs on the user's device.

## How it maps onto Hackatime

Studied from [hackclub/hackatime](https://github.com/hackclub/hackatime)
(`ARCHITECTURE.md`, `app/models/heartbeat.rb`, `app/models/concerns/heartbeatable.rb`,
`app/services/heartbeat_ingest.rb`, `app/models/goal.rb`).

| Hackatime | JamTime | Notes |
|---|---|---|
| Editor plugin (WakaTime protocol) sends heartbeats | `PracticeTracker` emits heartbeats from microphone detection | in-process; no network |
| `heartbeats` table is the source of truth | `practice_heartbeats` | instrument, confidence, status, source, detector, device, platform, level, session, segment hint |
| `fields_hash` + unique partial index → dedupe | `fields_hash` (FNV-1a 64) + unique index, `INSERT OR IGNORE` | crash replays and retries can't double-count |
| `HeartbeatIngest` normalises/validates | `Store.insertHeartbeats` validates time range and confidence; DB `CHECK`s | |
| Duration = Σ min(gap, 2 min timeout), gap attributed to current heartbeat | same ordering `(time, id)` and attribution; gaps > timeout contribute **0** (not the timeout) | dense heartbeats + explicit `paused` markers make a tail credit unnecessary and would count silence |
| Projects / languages are dimensions | instruments are the dimension | |
| Dashboard rollups are disposable caches | `practice_sessions` + `session_segments` are materialised from heartbeats and rebuilt idempotently | user edits make a session authoritative (`edited = 1`) |
| Streak = days with ≥ 15 min coding | configurable minutes/day (default 10) | |
| Goals: day/week/month, optional language/project filter | day/week/month, optional instrument | |
| Soft delete via `deleted_at` | tombstones on sessions, notes, goals, instruments | ready for future sync |

## Pipeline

```
getUserMedia (no echo cancellation / noise suppression / AGC)
  → AudioWorklet (public/worklets/pcm-capture.js): mono PCM, 100 ms chunks
  → StreamingResampler → 16 kHz, ring buffer of 0.975 s (never persisted)
  → every 0.5 s:
       YamnetClassifier (MediaPipe Tasks Audio, TFLite WASM)  — 521 AudioSet scores
       estimatePitch (YIN)                                      — physical-range prior
       rmsDb of the newest hop                                  — activity
  → DetectionEngine (pure TS)
       ActivityDetector: adaptive noise floor (fast fall, slow rise only on non-music)
       verdict: quiet | music | speech | recording | not_music
       instrument evidence = max weighted label score per enabled instrument
       pitch prior: a confident f0 below an instrument's range rules it out (and
         partly for the next 10 s)
       EMA smoothing + hysteresis (4 frames ≈ 2 s to switch), stale-instrument decay
       state machine: start after 2 sounding frames; pause after the grace period
  → PracticeTracker
       heartbeats: at start, every N s at the last *audible* moment, at changes,
       and a final one + `paused` marker on pause
       sessions: open across pauses, close after the idle gap or on mic stop;
       recent unfinished sessions resume after a reload/crash; stale ones are
       finalised on launch
       buffered writes with retry; DB dedupe makes retries safe
  → Store (SQLite) → sessions/segments rebuilt from heartbeats → UI statistics
```

### Why these durations are correct

* Silence: heartbeats are timestamped at the last audible frame, and a
  `paused` heartbeat closes the span, so rests longer than the grace period are
  never counted; rests shorter than it are (they are part of playing).
* Instrument switches: a closing heartbeat for the old instrument and an
  opening heartbeat for the new one share the change time, so no gap is
  mis-attributed. The change time is back-dated to the first frame of the
  hysteresis window.
* Crashes: heartbeats are flushed every frame; at most one heartbeat interval
  (default 5 s) of the final stretch can be lost. A resumed session gets an
  explicit `paused` marker so the downtime is not counted.
* Duplicates: identical observations hash identically and are rejected by the
  unique index.

## Code layout

| path | contents |
|---|---|
| `src/core/` | platform-free domain: types, hashing, durations, sessionizer, statistics, settings, instrument catalogue |
| `src/audio/` | capture, resampler, activity detector, pitch, YAMNet classifier, instrument scoring, detection engine |
| `src/tracking/` | `PracticeTracker` (heartbeats/sessions), `LiveTracking` (wires mic → model → engine → tracker) |
| `src/db/` | `SqlDriver` interface, sql.js / Tauri / Capacitor drivers, migrations, `Store` |
| `src/app/`, `src/pages/`, `src/ui/` | React app |
| `src-tauri/` | desktop shell + native SQLite commands (rusqlite) |
| `tests/` | Vitest unit/integration tests (real SQLite via sql.js) |
| `eval/` | detector evaluation on real recordings in headless Chromium |
| `e2e/` | full-app test with Chromium's fake microphone fed from a WAV file |

## Storage

One schema (`src/db/migrations.ts`) on every platform:

| platform | backend | location |
|---|---|---|
| Web / PWA | sql.js (SQLite → WASM), snapshotted to IndexedDB after writes | browser profile |
| Desktop (Tauri) | rusqlite, bundled SQLite, WAL | app data dir `jamtime.sqlite` |
| Mobile (Capacitor) | @capacitor-community/sqlite | app-private storage |

Native drivers fall back to sql.js if they fail to open.

## Future sync (not built)

Every row has a client-generated UUID, `updated_at` and (where deletable) a
`deleted_at` tombstone; heartbeats are immutable apart from corrections and
carry a content hash; `device`/`platform` are recorded. A sync service can
therefore exchange rows since a watermark with last-writer-wins on mutable
rows and union on heartbeats, without schema changes.
