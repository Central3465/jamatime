# JamTime

**Your musical journey, automatically tracked.**

JamTime is Hackatime for musicians. Turn on the microphone, play, and JamTime
works out *that* you are practising and *which instrument* you are playing —
flute, piano, violin, guitar, drums, saxophone, trumpet or cello — and records
it as practice sessions, with goals, streaks and analytics. Switch from flute to
piano and back, and the session shows exactly that.

JamTime is a hosted web app: one public server (deployable to Railway) serves
the app, the API and one SQLite database (`DATABASE_URL`). Sign in and your
practice is stored on the server and follows you to any device; the app also
keeps a local copy, so tracking works offline and catches up when you're back.
Audio is analysed on your device in one-second windows held only in memory —
nothing is ever recorded or uploaded, only heartbeats and session summaries
(never audio, never notes). The server powers a leaderboard, public profiles
and an admin dashboard for reviewing suspicious heartbeats — like Hackatime.
Signed out, the app still works, with data kept only in the browser.

## Status

| area | state |
|---|---|
| Microphone capture, activity detection, instrument classification (YAMNet, on-device) | ✅ working, tested end-to-end in Chromium with a fake mic device |
| Heartbeats → sessions → segments (switching, pauses, crash recovery, dedupe) | ✅ working, unit + integration tested on real SQLite |
| Dashboard, live view, history (filter/edit/notes/manual sessions), analytics, instruments, goals, settings, export/import | ✅ working in the browser (see `e2e/screenshots/`) |
| Web / PWA (sql.js + IndexedDB, offline service worker) | ✅ built and tested |
| Desktop (Tauri 2, native SQLite via rusqlite) | 🟡 builds and boots on Linux (under Xvfb): native DB created, migrated and seeded. Microphone inside WebKitGTK not yet tested (no audio device here); macOS/Windows not built |
| Mobile (Capacitor, native SQLite) | 🟡 Android project generates with mic permissions; not built (no Android SDK / Xcode here) |
| Accounts, two-way sync (upload + download to other devices), leaderboard, profiles, account settings | ✅ working: Node server + one shared SQLite file (`DATABASE_URL`); API, sync and full browser flow tested |
| Hosting on Railway (`Dockerfile`, `railway.json`) | 🟡 runtime image contents tested locally; not yet deployed to Railway |
| Admin dashboard: bans, leaderboard hiding, voiding sessions, heartbeat explorer, fraud signals, audit log | ✅ working, tested (API + browser) |

## Quick start

```bash
npm install            # also copies the MediaPipe WASM runtime into public/
npm run dev            # http://localhost:5173
npm test               # unit + integration tests (Vitest)
npm run build && npm run e2e     # full-app test with a fake microphone
npm run build && npm run e2e:accounts   # accounts, sync, leaderboard, admin (real server)
```

## Deploying to Railway

The repo has a `Dockerfile` and `railway.json`, so Railway builds and runs it
as is: one service serving the web app and the API on Railway's `PORT`.

1. Create a project from this GitHub repo (New Project → Deploy from GitHub repo).
2. Add a **volume** to the service, mounted at `/data`. The SQLite database
   lives there; without a volume it is wiped on every deploy.
3. Set the service variables:
   * `DATABASE_URL=file:/data/jamtime.sqlite` (any path on the volume; also
     accepted: `sqlite:///data/jamtime.sqlite` or a plain path);
   * `JAMTIME_ADMINS=yourname`, so your account becomes an admin when you sign up;
   * optionally `JAMTIME_REGISTRATION=closed` once everyone has signed up.
4. Generate a domain (Settings → Networking). Open it, go to **Account** and sign up.

Notes: run **one replica** (SQLite is a single file and the rate limiter is in
memory). Don't add a Railway Postgres plugin to this service: it would set
`DATABASE_URL` to a `postgres://` URL, which the server refuses with an error.
Railway's healthcheck uses `/api/v1/health`. Back up by copying the
`.sqlite` file from the volume (stop the service, or use `sqlite3 .backup`).
Desktop/mobile builds point at the deployment with `VITE_JAMTIME_SERVER=https://your-app.up.railway.app`
at build time (or Account → Server address); set `JAMTIME_CORS_ORIGINS` if you
want to limit which sites may call the API.

The same image runs anywhere: `docker build -t jamtime . && docker run -p 8787:8787 -v jamtime-data:/data jamtime`.

## API

All endpoints are under `/api/v1`, JSON in and out, and authenticated with
`Authorization: Bearer <token>` (from register/login) where marked 🔒.
Timestamps are epoch seconds.

| endpoint | |
|---|---|
| `GET /health`, `GET /config` | liveness; whether sign-ups are open |
| `POST /auth/register`, `POST /auth/login` | `{username, password}` → `{token, user}` |
| `POST /auth/logout` 🔒 | revoke this token |
| `GET /me`, `PATCH /me`, `DELETE /me` 🔒 | your account; delete needs `{password}` |
| `POST /me/password`, `GET /me/tokens`, `DELETE /me/tokens/:id` 🔒 | password and signed-in devices |
| `POST /sync` 🔒 | upload `{instruments, sessions, heartbeats}` (what the app does every minute) |
| `GET /sync?since=<cursor>` 🔒 | download everything changed after `cursor` (start at 0); repeat with the returned `cursor` while `more` is true |
| `GET /me/sessions` 🔒 | your sessions with segments, newest first; `from`, `to`, `instrument`, `limit` (≤ 200), `before` (cursor), `deleted=1` |
| `GET /me/sessions/:id` 🔒 | one session |
| `GET /me/heartbeats` 🔒 | raw heartbeats, oldest first; `from`, `to`, `session`, `limit` (≤ 5000), `after` (cursor) |
| `GET /me/instruments` 🔒 | your instrument catalogue |
| `GET /leaderboard?period=7d\|30d\|all&instrument=` | verified-time ranking |
| `GET /users/:username` | public profile and statistics |
| `/admin/...` 🔒 admin | overview, users, bans, heartbeat explorer, voiding, audit log |

Types for every response are in [`src/core/api.ts`](src/core/api.ts); the
app's typed client is [`src/account/api.ts`](src/account/api.ts).

### Running the server locally

```bash
npm run build
JAMTIME_ADMINS=yourname npm run server   # API + web app on http://localhost:8787
```

During development, `npm run dev:all` starts both the API server (restarting
on changes, :8787) and Vite (:5173), which proxies `/api` to it; Ctrl+C stops
both. (Or run `npm run server` and `npm run dev` in two terminals.) Settings (environment variables, see `.env.example`): `PORT` /
`JAMTIME_PORT` (8787), `DATABASE_URL` (SQLite file, default
`data/jamtime.sqlite`; `JAMTIME_DB` still works), `JAMTIME_ADMINS` (comma-separated
usernames that become admins when they sign up and at every start),
`JAMTIME_REGISTRATION=closed`, `JAMTIME_CORS_ORIGINS`, `JAMTIME_STATIC`
(`dist`). Admin CLI: `npm run server:cli -- promote|demote|unban <username>`,
`users`, `recompute`. The server needs Node 22.13+ (built-in `node:sqlite`).
Desktop and mobile builds talk to a server set under Account → Server
address (or `VITE_JAMTIME_SERVER` at build time); put it behind HTTPS.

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
* **Accounts:** no e-mail, so no password reset — an admin can't recover a
  forgotten password either (delete and re-register). Sign-in tokens live in
  the app's localStorage. The server is one process with an in-memory rate
  limiter; run one instance behind a TLS reverse proxy.
* **Leaderboard trust:** the server only sees what clients send. It re-derives
  time from heartbeats (silence and overlapping devices never count, manual
  sessions don't count), and the admin signals catch crude scripts, but a
  determined cheat who imitates the tracker's noise can't be detected
  automatically — that's what the human review is for, as in Hackatime.
* Heartbeats pruned on a device before it was ever signed in can't be
  uploaded, so older practice may count in the profile but not in verified time.

## Docs

* [Architecture](docs/ARCHITECTURE.md) — how JamTime adapts Hackatime's heartbeat model, the detection pipeline, storage per platform.
* [Evaluation](eval/README.md)

## Licence

MIT. YAMNet model: Apache-2.0 (Google). MediaPipe: Apache-2.0.
