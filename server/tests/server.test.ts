import { beforeEach, describe, expect, it } from "vitest";
import type {
  AdminHeartbeatPage,
  AdminUserDetail,
  AdminUserRow,
  AuthResponse,
  Leaderboard,
  HeartbeatPage,
  Profile,
  SessionPage,
  SyncHeartbeat,
  SyncPullResponse,
  SyncResponse,
  SyncSession,
  TokenInfo,
} from "../../src/core/api";
import { heartbeatFieldsHash } from "../../src/core/hash";
import { uuid } from "../../src/core/ids";
import { createApp, type JamTimeApp } from "../app";
import { databasePath, openDb, type Db } from "../db";

const T0 = 1_780_000_000; // a fixed "now" in 2026
let clock = T0;
let db: Db;
let app: JamTimeApp;

beforeEach(() => {
  clock = T0;
  db = openDb(":memory:");
  app = createApp({ db, admins: ["root"], now: () => clock });
});

async function call<T = unknown>(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const json = (await res.json()) as T & { error?: string; code?: string };
  return { status: res.status, json };
}

async function register(username: string, password = "correct horse battery") {
  const r = await call<AuthResponse>("POST", "/auth/register", { body: { username, password } });
  expect(r.status).toBe(201);
  return r.json;
}

/** A session of continuous playing: heartbeats every `step` s from `start` for `seconds`, then a pause. */
function practice(opts: {
  start: number;
  seconds: number;
  step?: number;
  instrument?: string | null;
  device?: string;
  sessionId?: string;
  jitter?: boolean;
}): { session: SyncSession; heartbeats: SyncHeartbeat[] } {
  const step = opts.step ?? 5;
  const sessionId = opts.sessionId ?? uuid();
  const instrumentId = opts.instrument === undefined ? "piano" : opts.instrument;
  const device = opts.device ?? "dev-a";
  const heartbeats: SyncHeartbeat[] = [];
  const mk = (time: number, status: "playing" | "paused", i: number): SyncHeartbeat => ({
    id: uuid(),
    sessionId,
    time,
    instrumentId,
    confidence: opts.jitter === false ? 0.5 : 0.4 + ((i * 37) % 50) / 100,
    status,
    source: "auto",
    detector: "yamnet-mediapipe/1",
    device,
    platform: "web",
    levelDb: opts.jitter === false ? -30 : -30 - ((i * 13) % 9),
    fieldsHash: heartbeatFieldsHash({ userId: "local", sessionId, time, instrumentId, status, source: "auto" }),
  });
  let i = 0;
  for (let t = 0; t <= opts.seconds; t += step) heartbeats.push(mk(opts.start + t + (opts.jitter === false ? 0 : (i % 3) * 0.013), "playing", i++));
  const last = heartbeats[heartbeats.length - 1].time;
  heartbeats.push(mk(last + 0.001, "paused", i)); // like the tracker: just after the last sound
  const session: SyncSession = {
    id: sessionId,
    primaryInstrumentId: instrumentId,
    startedAt: opts.start,
    endedAt: last,
    durationSeconds: last - opts.start,
    avgConfidence: 0.6,
    source: "auto",
    status: "completed",
    edited: false,
    device,
    platform: "web",
    createdAt: opts.start,
    updatedAt: last,
    deletedAt: null,
    segments: [{ id: uuid(), instrumentId, startedAt: opts.start, endedAt: last, durationSeconds: last - opts.start, source: "auto" }],
  };
  return { session, heartbeats };
}

const sync = (token: string, payload: { session: SyncSession; heartbeats: SyncHeartbeat[] }[], instruments: unknown[] = []) =>
  call<SyncResponse>("POST", "/sync", {
    token,
    body: { instruments, sessions: payload.map((p) => p.session), heartbeats: payload.flatMap((p) => p.heartbeats) },
  });

const leaderboard = (period = "7d", token?: string, extra = "") => call<Leaderboard>("GET", `/leaderboard?period=${period}${extra}`, { token });

describe("accounts", () => {
  it("registers, signs in and reads /me", async () => {
    const a = await register("Alice");
    expect(a.user.username).toBe("Alice");
    expect(a.user.role).toBe("user");
    expect(a.token).toMatch(/^jt_/);
    const me = await call("GET", "/me", { token: a.token });
    expect(me.status).toBe(200);

    const login = await call<AuthResponse>("POST", "/auth/login", { body: { username: "alice", password: "correct horse battery" } });
    expect(login.status).toBe(200); // usernames are case-insensitive
    const bad = await call("POST", "/auth/login", { body: { username: "alice", password: "nope nope nope" } });
    expect(bad.status).toBe(401);
    const ghost = await call("POST", "/auth/login", { body: { username: "ghost", password: "nope nope nope" } });
    expect(ghost.status).toBe(401);
    expect(ghost.json.error).toBe(bad.json.error); // no username enumeration
  });

  it("validates sign-ups", async () => {
    await register("alice");
    expect((await call("POST", "/auth/register", { body: { username: "ALICE", password: "long enough pw" } })).status).toBe(409);
    expect((await call("POST", "/auth/register", { body: { username: "a!", password: "long enough pw" } })).status).toBe(400);
    expect((await call("POST", "/auth/register", { body: { username: "bob", password: "short" } })).status).toBe(400);
    expect((await call("GET", "/me")).status).toBe(401);
    expect((await call("GET", "/me", { token: "jt_forged" })).status).toBe(401);
  });

  it("promotes configured admins at sign-up", async () => {
    const r = await register("root");
    expect(r.user.role).toBe("admin");
  });

  it("updates the profile and changes the password, signing out other devices", async () => {
    const a = await register("alice");
    const second = (await call<AuthResponse>("POST", "/auth/login", { body: { username: "alice", password: "correct horse battery" } })).json.token;
    const p = await call("PATCH", "/me", { token: a.token, body: { displayName: "Alice B", bio: "Cellist", isPublic: false, timezone: "Europe/London" } });
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ displayName: "Alice B", bio: "Cellist", isPublic: false, timezone: "Europe/London" });
    expect((await call("PATCH", "/me", { token: a.token, body: { timezone: "Mars/Olympus" } })).status).toBe(400);

    const tokens = await call<TokenInfo[]>("GET", "/me/tokens", { token: a.token });
    expect(tokens.json).toHaveLength(2);
    expect(tokens.json.filter((t) => t.current)).toHaveLength(1);

    expect((await call("POST", "/me/password", { token: a.token, body: { currentPassword: "wrong", newPassword: "another long one" } })).status).toBe(400);
    expect((await call("POST", "/me/password", { token: a.token, body: { currentPassword: "correct horse battery", newPassword: "another long one" } })).status).toBe(200);
    expect((await call("GET", "/me", { token: second })).status).toBe(401);
    expect((await call("GET", "/me", { token: a.token })).status).toBe(200);
  });

  it("deletes an account with its synced data", async () => {
    const a = await register("alice");
    await sync(a.token, [practice({ start: T0 - 3600, seconds: 600 })]);
    expect((await call("DELETE", "/me", { token: a.token, body: { password: "wrong" } })).status).toBe(400);
    expect((await call("DELETE", "/me", { token: a.token, body: { password: "correct horse battery" } })).status).toBe(200);
    expect(Number((db.prepare(`SELECT COUNT(*) AS n FROM heartbeats`).get() as { n: number }).n)).toBe(0);
    expect((await call("GET", "/me", { token: a.token })).status).toBe(401);
  });
});

describe("sync and verified time", () => {
  it("stores heartbeats idempotently and derives verified time like the app", async () => {
    const a = await register("alice");
    const p = practice({ start: T0 - 3600, seconds: 600 });
    const r1 = await sync(a.token, [p]);
    expect(r1.status).toBe(200);
    expect(r1.json.heartbeatsInserted).toBe(p.heartbeats.length);
    expect(r1.json.rejected).toEqual([]);
    const r2 = await sync(a.token, [p]);
    expect(r2.json.heartbeatsInserted).toBe(0);
    expect(r2.json.duplicates).toBe(p.heartbeats.length);

    const lb = await leaderboard("7d", a.token);
    expect(lb.json.entries).toHaveLength(1);
    expect(lb.json.entries[0].seconds).toBeGreaterThanOrEqual(599);
    expect(lb.json.entries[0].seconds).toBeLessThanOrEqual(601);
    expect(lb.json.entries[0].isMe).toBe(true);
    expect(lb.json.entries[0].topInstrument?.id).toBe("piano");
  });

  it("never counts silence: gaps over the timeout and pauses add nothing", async () => {
    const a = await register("alice");
    // Two 5-minute bursts with a 10-minute silent gap, same session.
    const sid = uuid();
    const p1 = practice({ start: T0 - 7200, seconds: 300, sessionId: sid });
    const p2 = practice({ start: T0 - 7200 + 900, seconds: 300, sessionId: sid });
    p1.heartbeats.pop(); // no pause marker: simulates a crash; the gap still counts 0
    await sync(a.token, [{ session: p1.session, heartbeats: [...p1.heartbeats, ...p2.heartbeats] }]);
    const lb = await leaderboard("7d", a.token);
    expect(Math.abs(lb.json.entries[0].seconds - 600)).toBeLessThanOrEqual(1);
  });

  it("doesn't double count the same minutes sent from two devices", async () => {
    const a = await register("alice");
    const one = practice({ start: T0 - 3600, seconds: 1200, device: "phone" });
    const two = practice({ start: T0 - 3600 + 2, seconds: 1200, device: "laptop" });
    await sync(a.token, [one, two]);
    const lb = await leaderboard("7d", a.token);
    expect(lb.json.entries[0].seconds).toBeLessThanOrEqual(1205);
    expect(lb.json.entries[0].seconds).toBeGreaterThanOrEqual(1150);
  });

  it("handles out-of-order uploads (a later batch filling an earlier gap)", async () => {
    const a = await register("alice");
    const p = practice({ start: T0 - 3600, seconds: 600 });
    const firstHalf = p.heartbeats.filter((_, i) => i % 2 === 0);
    const secondHalf = p.heartbeats.filter((_, i) => i % 2 === 1);
    await sync(a.token, [{ session: p.session, heartbeats: secondHalf }]);
    await sync(a.token, [{ session: p.session, heartbeats: firstHalf }]);
    const lb = await leaderboard("7d", a.token);
    expect(Math.abs(lb.json.entries[0].seconds - 600)).toBeLessThanOrEqual(1);
  });

  it("rejects invalid items individually and reports why", async () => {
    const a = await register("alice");
    const p = practice({ start: T0 - 3600, seconds: 60 });
    const future = { ...p.heartbeats[0], id: uuid(), time: T0 + 3600, fieldsHash: "deadbeefdeadbeef" };
    const orphan = { ...p.heartbeats[1], id: uuid(), sessionId: "nope", fieldsHash: "cafebabecafebabe" };
    const badConf = { ...p.heartbeats[2], id: uuid(), confidence: 3, fieldsHash: "0123456789abcdef" };
    const r = await call<SyncResponse>("POST", "/sync", {
      token: a.token,
      body: { instruments: [], sessions: [p.session], heartbeats: [...p.heartbeats, future, orphan, badConf] },
    });
    expect(r.status).toBe(200);
    expect(r.json.heartbeatsInserted).toBe(p.heartbeats.length);
    expect(r.json.rejected.map((x) => x.reason).sort()).toEqual(["confidence must be within 0..1", "time is in the future", "unknown session"]);
    expect((await call("POST", "/sync", { token: a.token, body: { heartbeats: new Array(6000).fill(p.heartbeats[0]) } })).status).toBe(413);
  });

  it("applies instrument corrections and session deletes", async () => {
    const a = await register("alice");
    const p = practice({ start: T0 - 3600, seconds: 600, instrument: "flute" });
    await sync(a.token, [p]);
    // The app relabels heartbeats (same fields hash) after a correction.
    const fixed = p.heartbeats.map((h) => ({ ...h, instrumentId: "violin", source: "corrected" as const }));
    const r = await sync(a.token, [{ session: { ...p.session, updatedAt: p.session.updatedAt + 10 }, heartbeats: fixed }]);
    expect(r.json.heartbeatsUpdated).toBe(p.heartbeats.length);
    expect((await leaderboard("7d", a.token, "&instrument=violin")).json.entries).toHaveLength(1);
    expect((await leaderboard("7d", a.token, "&instrument=flute")).json.entries).toHaveLength(0);

    // Deleting the session in the app removes its time from the leaderboard.
    await sync(a.token, [{ session: { ...p.session, deletedAt: T0, updatedAt: T0 }, heartbeats: [] }]);
    expect((await leaderboard("7d", a.token)).json.entries).toHaveLength(0);
    // A stale copy from a slow device doesn't resurrect it.
    await sync(a.token, [{ session: { ...p.session, updatedAt: p.session.updatedAt + 20 }, heartbeats: [] }]);
    expect((await leaderboard("7d", a.token)).json.entries).toHaveLength(0);
  });
});

describe("download (pull) and the read API", () => {
  it("pages through everything that changed, then only new changes", async () => {
    const { token } = await register("alice");
    const a = practice({ start: T0 - 7200, seconds: 600, instrument: "flute" });
    const b = practice({ start: T0 - 3600, seconds: 300, instrument: "piano" });
    await sync(token, [a, b]);

    // Small pages: every heartbeat arrives exactly once, each with its session.
    const seen = new Set<string>();
    let since = 0;
    for (let i = 0; i < 100; i++) {
      const r = await call<SyncPullResponse>("GET", `/sync?since=${since}&heartbeats=50&sessions=1`, { token });
      expect(r.status).toBe(200);
      const sessionIds = new Set(r.json.sessions.map((s) => s.id));
      for (const h of r.json.heartbeats) {
        expect(sessionIds.has(h.sessionId)).toBe(true);
        seen.add(h.id);
      }
      since = r.json.cursor;
      if (!r.json.more) break;
    }
    expect(seen.size).toBe(a.heartbeats.length + b.heartbeats.length);

    // Caught up: nothing new.
    const idle = await call<SyncPullResponse>("GET", `/sync?since=${since}`, { token });
    expect(idle.json.sessions).toHaveLength(0);
    expect(idle.json.heartbeats).toHaveLength(0);
    expect(idle.json.more).toBe(false);

    // A change (deleting a session) shows up after the cursor.
    clock += 10;
    await sync(token, [{ session: { ...b.session, deletedAt: clock, updatedAt: clock }, heartbeats: [] }]);
    const next = await call<SyncPullResponse>("GET", `/sync?since=${since}`, { token });
    expect(next.json.sessions.map((s) => [s.id, s.deletedAt])).toEqual([[b.session.id, clock]]);

    // Another account's data never leaks.
    const bob = await register("bobby");
    const other = await call<SyncPullResponse>("GET", "/sync?since=0", { token: bob.token });
    expect(other.json.sessions).toHaveLength(0);
    expect(other.json.heartbeats).toHaveLength(0);
    expect((await call("GET", "/sync")).status).toBe(401);
  });

  it("lists sessions and heartbeats with filters and cursors", async () => {
    const { token } = await register("alice");
    const runs = [0, 1, 2, 3, 4].map((k) => practice({ start: T0 - 86400 + k * 3600, seconds: 120, instrument: k % 2 ? "flute" : "piano" }));
    await sync(token, runs);

    const p1 = await call<SessionPage>("GET", "/me/sessions?limit=2", { token });
    expect(p1.json.sessions.map((s) => s.id)).toEqual([runs[4].session.id, runs[3].session.id]);
    expect(p1.json.sessions[0].segments).toHaveLength(1);
    const p2 = await call<SessionPage>("GET", `/me/sessions?limit=10&before=${encodeURIComponent(p1.json.nextBefore!)}`, { token });
    expect(p2.json.sessions).toHaveLength(3);
    expect(p2.json.nextBefore).toBeNull();

    const flute = await call<SessionPage>("GET", "/me/sessions?instrument=flute", { token });
    expect(flute.json.sessions).toHaveLength(2);
    const ranged = await call<SessionPage>("GET", `/me/sessions?from=${T0 - 86400 + 3600}&to=${T0 - 86400 + 3 * 3600}`, { token });
    expect(ranged.json.sessions).toHaveLength(2);

    const one = await call<SyncSession>("GET", `/me/sessions/${runs[0].session.id}`, { token });
    expect(one.json.durationSeconds).toBeCloseTo(runs[0].session.durationSeconds, 3);
    expect((await call("GET", "/me/sessions/nope", { token })).status).toBe(404);

    const hb = await call<HeartbeatPage>("GET", `/me/heartbeats?session=${runs[0].session.id}&limit=10`, { token });
    expect(hb.json.heartbeats).toHaveLength(10);
    const rest = await call<HeartbeatPage>("GET", `/me/heartbeats?session=${runs[0].session.id}&limit=1000&after=${encodeURIComponent(hb.json.nextAfter!)}`, { token });
    expect(hb.json.heartbeats.length + rest.json.heartbeats.length).toBe(runs[0].heartbeats.length);
    expect(rest.json.nextAfter).toBeNull();

    expect((await call("GET", "/me/sessions?from=abc", { token })).status).toBe(400);
  });
});

describe("DATABASE_URL", () => {
  it("accepts SQLite URLs and plain paths, and refuses other databases", () => {
    expect(databasePath({ DATABASE_URL: "file:/data/jamtime.sqlite" })).toBe("/data/jamtime.sqlite");
    expect(databasePath({ DATABASE_URL: "file:///data/jamtime.sqlite" })).toBe("/data/jamtime.sqlite");
    expect(databasePath({ DATABASE_URL: "sqlite:///data/jamtime.sqlite?mode=rwc" })).toBe("/data/jamtime.sqlite");
    expect(databasePath({ DATABASE_URL: "/data/x.db" })).toBe("/data/x.db");
    expect(databasePath({ DATABASE_URL: "file:./data/x.db" })).toBe(`${process.cwd()}/data/x.db`);
    expect(databasePath({ DATABASE_URL: ":memory:" })).toBe(":memory:");
    expect(databasePath({ JAMTIME_DB: "/tmp/j.sqlite" })).toBe("/tmp/j.sqlite");
    expect(databasePath({})).toBe(`${process.cwd()}/data/jamtime.sqlite`);
    expect(() => databasePath({ DATABASE_URL: "postgresql://u:p@host:5432/db" })).toThrow(/SQLite/);
  });
});

describe("leaderboard and profiles", () => {
  it("ranks verified time, excludes manual sessions and respects opt-out", async () => {
    const a = await register("alice");
    const b = await register("bob");
    const c = await register("carol");
    await sync(a.token, [practice({ start: T0 - 3600, seconds: 1800 })]);
    await sync(b.token, [practice({ start: T0 - 3600, seconds: 900, instrument: "drums" })]);
    // Carol only logs manual time: no heartbeats, so nothing to rank.
    const manual = practice({ start: T0 - 3600, seconds: 3000 });
    await sync(c.token, [{ session: { ...manual.session, source: "manual", edited: true }, heartbeats: [] }]);

    const lb = await leaderboard("7d");
    expect(lb.json.entries.map((e) => e.username)).toEqual(["alice", "bob"]);
    expect(lb.json.entries.map((e) => e.rank)).toEqual([1, 2]);
    expect(lb.json.me).toBeNull();

    // Old practice falls out of the 7-day window but stays in all-time.
    clock = T0 + 8 * 86400;
    expect((await leaderboard("7d")).json.entries).toHaveLength(0);
    expect((await leaderboard("all")).json.entries).toHaveLength(2);

    await call("PATCH", "/me", { token: a.token, body: { showOnLeaderboard: false } });
    expect((await leaderboard("all")).json.entries.map((e) => e.username)).toEqual(["bob"]);
  });

  it("shows the caller's own rank outside the top N", async () => {
    const users = [];
    for (let i = 0; i < 4; i++) users.push(await register(`user${i}`));
    for (let i = 0; i < 4; i++) await sync(users[i].token, [practice({ start: T0 - 3600, seconds: 300 * (i + 1) })]);
    const lb = await leaderboard("7d", users[0].token, "&limit=2");
    expect(lb.json.entries).toHaveLength(2);
    expect(lb.json.me?.username).toBe("user0");
    expect(lb.json.me?.rank).toBe(4);
  });

  it("serves public profiles with statistics and hides private ones", async () => {
    const a = await register("alice");
    const b = await register("bob");
    await sync(a.token, [practice({ start: T0 - 3600, seconds: 1200 })], [
      { id: "piano", name: "Grand piano", family: "keyboard", color: "#e76624", isBuiltin: true, updatedAt: T0 - 10, deletedAt: null },
    ]);
    const manual = practice({ start: T0 - 86400, seconds: 1800, instrument: "piano" });
    await sync(a.token, [{ session: { ...manual.session, source: "manual", edited: true }, heartbeats: [] }]);

    const p = await call<Profile>("GET", "/users/ALICE", { token: b.token });
    expect(p.status).toBe(200);
    expect(p.json.isPrivate).toBe(false);
    expect(Math.round(p.json.stats.totalSeconds)).toBe(3000);
    expect(Math.round(p.json.stats.manualSeconds)).toBe(1800);
    expect(Math.abs(p.json.stats.verifiedSeconds - 1200)).toBeLessThanOrEqual(1);
    expect(p.json.stats.sessionCount).toBe(2);
    expect(p.json.stats.rank7d).toBe(1);
    expect(p.json.instruments[0]).toMatchObject({ id: "piano", name: "Grand piano" });
    expect(p.json.hourly.reduce((s, h) => s + h[2], 0)).toBeGreaterThanOrEqual(2998);
    expect(p.json.recentSessions).toHaveLength(2);

    await call("PATCH", "/me", { token: a.token, body: { isPublic: false } });
    const hidden = await call<Profile>("GET", "/users/alice", { token: b.token });
    expect(hidden.json.isPrivate).toBe(true);
    expect(hidden.json.stats.totalSeconds).toBe(0);
    expect((await call<Profile>("GET", "/users/alice", { token: a.token })).json.isPrivate).toBe(false);
    expect((await call("GET", "/users/nobody")).status).toBe(404);
  });
});

describe("admin", () => {
  it("is admin-only", async () => {
    const a = await register("alice");
    expect((await call("GET", "/admin/users", { token: a.token })).status).toBe(403);
    expect((await call("GET", "/admin/users")).status).toBe(401);
  });

  it("bans an account: sign-in refused with the reason, tokens revoked, hidden everywhere", async () => {
    const root = await register("root");
    const a = await register("alice");
    await sync(a.token, [practice({ start: T0 - 3600, seconds: 900 })]);
    expect((await leaderboard()).json.entries).toHaveLength(1);

    expect((await call("POST", `/admin/users/${a.user.id}/ban`, { token: root.token, body: {} })).status).toBe(400); // reason required
    expect((await call("POST", `/admin/users/${root.user.id}/ban`, { token: root.token, body: { reason: "x" } })).status).toBe(400);
    const ban = await call<AdminUserRow>("POST", `/admin/users/${a.user.id}/ban`, { token: root.token, body: { reason: "Scripted heartbeats" } });
    expect(ban.status).toBe(200);
    expect(ban.json.bannedAt).not.toBeNull();

    const me = await call("GET", "/me", { token: a.token });
    expect(me.status).toBe(401); // token revoked
    const login = await call("POST", "/auth/login", { body: { username: "alice", password: "correct horse battery" } });
    expect(login.status).toBe(403);
    expect(login.json.code).toBe("banned");
    expect(login.json.error).toContain("Scripted heartbeats");
    expect((await leaderboard()).json.entries).toHaveLength(0);
    expect((await call("GET", "/users/alice")).status).toBe(404);
    expect((await call("GET", "/users/alice", { token: root.token })).status).toBe(200); // admins still see it

    await call("POST", `/admin/users/${a.user.id}/unban`, { token: root.token, body: {} });
    expect((await call("POST", "/auth/login", { body: { username: "alice", password: "correct horse battery" } })).status).toBe(200);
    expect((await leaderboard()).json.entries).toHaveLength(1);

    const audit = await call<{ action: string; reason: string }[]>("GET", "/admin/audit", { token: root.token });
    expect(audit.json.map((x) => x.action)).toEqual(["unban", "ban"]);
    expect(audit.json[1].reason).toBe("Scripted heartbeats");
  });

  it("shows heartbeats with paging, voids sessions and hides users from the leaderboard", async () => {
    const root = await register("root");
    const a = await register("alice");
    const p = practice({ start: T0 - 3600, seconds: 1200 }); // 241 playing + 1 paused
    await sync(a.token, [p]);

    const page1 = await call<AdminHeartbeatPage>("GET", `/admin/users/${a.user.id}/heartbeats?limit=100`, { token: root.token });
    expect(page1.json.total).toBe(p.heartbeats.length);
    expect(page1.json.heartbeats).toHaveLength(100);
    expect(page1.json.heartbeats[0].time).toBeGreaterThanOrEqual(page1.json.heartbeats[99].time);
    const seen = new Set(page1.json.heartbeats.map((h) => h.id));
    let cursor = page1.json.nextBefore;
    while (cursor) {
      const next = await call<AdminHeartbeatPage>("GET", `/admin/users/${a.user.id}/heartbeats?limit=100&before=${cursor}`, { token: root.token });
      next.json.heartbeats.forEach((h) => seen.add(h.id));
      cursor = next.json.nextBefore;
    }
    expect(seen.size).toBe(p.heartbeats.length);

    const detail = await call<AdminUserDetail>("GET", `/admin/users/${a.user.id}`, { token: root.token });
    expect(detail.json.sessions[0].id).toBe(p.session.id);
    expect(Math.abs(detail.json.sessions[0].verifiedSeconds - 1200)).toBeLessThanOrEqual(1);
    expect(detail.json.devices[0]).toMatchObject({ device: "dev-a", heartbeats: p.heartbeats.length });

    expect((await call("POST", `/admin/users/${a.user.id}/sessions/${p.session.id}/void`, { token: root.token, body: { reason: "replayed audio" } })).status).toBe(200);
    expect((await leaderboard()).json.entries).toHaveLength(0);
    await call("POST", `/admin/users/${a.user.id}/sessions/${p.session.id}/unvoid`, { token: root.token, body: {} });
    expect((await leaderboard()).json.entries).toHaveLength(1);

    await call("PATCH", `/admin/users/${a.user.id}`, { token: root.token, body: { leaderboardHidden: true, reason: "under review" } });
    expect((await leaderboard()).json.entries).toHaveLength(0);
    // Hidden users can still sign in and sync.
    expect((await call("GET", "/me", { token: a.token })).status).toBe(200);
  });

  it("flags scripted heartbeats but not realistic ones", async () => {
    const root = await register("root");
    const bot = await register("bot");
    const human = await register("human");
    await sync(bot.token, [practice({ start: T0 - 6 * 3600, seconds: 5 * 3600, jitter: false })]);
    await sync(human.token, [practice({ start: T0 - 3600, seconds: 1800 })]);
    const botSignals = (await call<AdminUserDetail>("GET", `/admin/users/${bot.user.id}`, { token: root.token })).json.signals.map((s) => s.id);
    expect(botSignals).toEqual(expect.arrayContaining(["uniform-confidence", "constant-level", "regular-intervals:dev-a", "long-run"]));
    const humanSignals = (await call<AdminUserDetail>("GET", `/admin/users/${human.user.id}`, { token: root.token })).json.signals;
    expect(humanSignals.filter((s) => s.severity !== "info")).toEqual([]);
  });

  it("manages roles safely", async () => {
    const root = await register("root");
    const a = await register("alice");
    expect((await call("PATCH", `/admin/users/${root.user.id}`, { token: root.token, body: { role: "user" } })).status).toBe(400);
    expect((await call("PATCH", `/admin/users/${a.user.id}`, { token: root.token, body: { role: "admin" } })).status).toBe(200);
    expect((await call("GET", "/admin/overview", { token: a.token })).status).toBe(200);
    expect((await call("POST", `/admin/users/${a.user.id}/ban`, { token: root.token, body: { reason: "x" } })).status).toBe(400);
  });

  it("rate-limits password guessing", async () => {
    await register("alice");
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await call("POST", "/auth/login", { body: { username: "alice", password: `guess-${i}-xxxx` } })).status;
    expect(last).toBe(429);
  });
});
