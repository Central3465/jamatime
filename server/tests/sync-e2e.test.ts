import { serve, type ServerType } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountManager } from "../../src/account/account";
import { ApiClient } from "../../src/account/api";
import { DetectionEngine } from "../../src/audio/engine";
import { builtinInstrumentRecords } from "../../src/core/instruments";
import { DEFAULT_SETTINGS, effectiveTimeout } from "../../src/core/settings";
import { openSqlJs } from "../../src/db/drivers/sqljs";
import { Store } from "../../src/db/store";
import { PracticeTracker } from "../../src/tracking/tracker";
import { createApp } from "../app";
import { openDb, type Db } from "../db";

/**
 * Whole-stack test: the real detection engine and tracker write practice into
 * the app's local SQLite store; the AccountManager uploads it over HTTP to a
 * real server process; the leaderboard must match what the app itself counts.
 */
const scores = (o: Record<string, number>) => new Map(Object.entries(o));
const FLUTE = scores({ Music: 0.9, Flute: 0.7 });
const PIANO = scores({ Music: 0.95, Piano: 0.8 });

let db: Db;
let server: ServerType;
let base: string;
let store: Store;
let clock: number;

beforeEach(async () => {
  db = openDb(":memory:");
  const app = createApp({ db, admins: ["root"] });
  server = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0 }, () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = await Store.open(await openSqlJs(), { device: "test-device", platform: "test" });
  clock = Math.floor(Date.now() / 1000) - 5 * 3600;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
});

async function practise(plan: [number, Map<string, number> | null][]) {
  const engine = new DetectionEngine({
    instruments: builtinInstrumentRecords(0),
    minConfidence: 0.2,
    gracePeriodSeconds: 6,
    sensitivity: 0.5,
    ignoreSpeech: true,
    ignoreLikelyRecordings: true,
    trackUnidentified: false,
    lockedInstrumentId: null,
  });
  const tracker = new PracticeTracker({ store, settings: DEFAULT_SETTINGS, detector: "yamnet-mediapipe/1", device: "test-device", platform: "test", now: () => clock });
  await tracker.start();
  for (const [secs, s] of plan) {
    for (let i = 0; i < secs * 2; i++) {
      clock += 0.5;
      const ev = engine.process({ time: clock, levelDb: s ? -25 - (i % 7) : -80, scores: s, dt: 0.5 });
      await tracker.onFrame(ev, engine.state);
    }
  }
  await tracker.stop();
}

const account = () => new AccountManager(store, { label: "test", storage: null });

describe("app ⇄ server sync", () => {
  it("uploads tracked practice; server-verified time matches the app's own count", async () => {
    await practise([[3, null], [20 * 60, FLUTE], [10 * 60, PIANO], [10, null], [5 * 60, FLUTE], [10, null]]);
    const [session] = await store.listSessions();
    expect(session.durationSeconds).toBeGreaterThan(34 * 60);

    const acc = account();
    acc.setServerUrl(base);
    await acc.register("alice", "correct horse battery");
    await acc.sync();
    acc.stop();
    expect(acc.state.sync.state).toBe("idle");
    expect(acc.state.sync.pending).toEqual({ sessions: 0, heartbeats: 0 });

    const lb = await new ApiClient(base).leaderboard("7d", null);
    expect(lb.entries).toHaveLength(1);
    const local = session.durationSeconds;
    expect(Math.abs(lb.entries[0].seconds - local)).toBeLessThanOrEqual(2);
    expect(lb.entries[0].topInstrument?.id).toBe("flute");

    // Per-instrument time agrees too.
    const flute = await new ApiClient(base).leaderboard("7d", "flute");
    const localFlute = session.segments.filter((g) => g.instrumentId === "flute").reduce((a, g) => a + g.durationSeconds, 0);
    expect(Math.abs(flute.entries[0].seconds - localFlute)).toBeLessThanOrEqual(2);

    // Nothing left to upload; a second sync sends nothing new.
    const before = Number((db.prepare(`SELECT COUNT(*) AS n FROM heartbeats`).get() as { n: number }).n);
    await acc.sync();
    expect(Number((db.prepare(`SELECT COUNT(*) AS n FROM heartbeats`).get() as { n: number }).n)).toBe(before);
  });

  it("propagates corrections and deletions made in the app", async () => {
    await practise([[3, null], [10 * 60, FLUTE], [10, null]]);
    const acc = account();
    acc.setServerUrl(base);
    await acc.register("alice", "correct horse battery");
    await acc.sync();
    const [session] = await store.listSessions();

    await store.correctHeartbeats(session.id, session.startedAt, session.endedAt, "violin", effectiveTimeout(DEFAULT_SETTINGS));
    expect((await store.pendingSync()).heartbeats).toBeGreaterThan(0);
    await acc.sync();
    expect((await new ApiClient(base).leaderboard("7d", "violin")).entries).toHaveLength(1);
    expect((await new ApiClient(base).leaderboard("7d", "flute")).entries).toHaveLength(0);

    await store.deleteSession(session.id);
    await acc.sync();
    acc.stop();
    expect((await new ApiClient(base).leaderboard("7d", null)).entries).toHaveLength(0);
  });

  it("re-uploads history when this device signs in to a different account, and stops on a ban", async () => {
    await practise([[3, null], [5 * 60, PIANO], [10, null]]);
    const acc = account();
    acc.setServerUrl(base);
    await acc.register("alice", "correct horse battery");
    await acc.sync();
    await acc.logout();
    expect(acc.state.status).toBe("signed-out");

    await acc.register("bob", "another good password");
    await acc.sync();
    const lb = await new ApiClient(base).leaderboard("7d", null);
    expect(lb.entries.map((e) => e.username).sort()).toEqual(["alice", "bob"]);

    // An admin bans bob; his next sync is refused and the app shows why.
    const root = new ApiClient(base);
    const r = await root.register({ username: "root", password: "admin password!" });
    root.token = r.token;
    const bob = (await root.adminUsers("bob", "all", "recent"))[0];
    await root.adminBan(bob.id, "Testing bans");
    await practise([[3, null], [60, PIANO], [10, null]]);
    await acc.sync();
    // Bans revoke every token: the app learns on its next request.
    expect(acc.state.status).toBe("expired");
    await expect(acc.login("bob", "another good password")).rejects.toThrow(/Testing bans/);
    expect(acc.state.status).toBe("banned");
    expect(acc.state.message).toContain("Testing bans");
    acc.stop();
  });

  it("restores an account's history on a second device and keeps both devices in step", async () => {
    await practise([[3, null], [10 * 60, FLUTE], [10, null]]);
    const a = account();
    a.setServerUrl(base);
    await a.register("alice", "correct horse battery");
    await a.sync();
    const [sessionA] = await store.listSessions();

    // A second device: empty database, same account.
    const storeB = await Store.open(await openSqlJs(), { device: "laptop", platform: "test" });
    const b = new AccountManager(storeB, { label: "laptop", storage: null });
    let pulled = 0;
    b.onDataPulled(() => pulled++);
    b.setServerUrl(base);
    await b.login("alice", "correct horse battery");
    await b.sync();
    expect(pulled).toBeGreaterThan(0);
    const [sessionB] = await storeB.listSessions();
    expect(sessionB.id).toBe(sessionA.id);
    expect(sessionB.durationSeconds).toBeCloseTo(sessionA.durationSeconds, 3);
    expect(sessionB.segments.map((g) => g.instrumentId)).toEqual(sessionA.segments.map((g) => g.instrumentId));
    expect((await storeB.heartbeatsForSession(sessionA.id)).length).toBe((await store.heartbeatsForSession(sessionA.id)).length);
    // Downloaded data isn't uploaded back, and a remote session is never "recovered" here.
    expect(await storeB.pendingSync()).toEqual({ sessions: 0, heartbeats: 0 });
    expect(await storeB.activeSessions()).toEqual([]);

    // An edit on device B reaches device A.
    await storeB.deleteSession(sessionA.id);
    await b.sync();
    await a.sync();
    expect(await store.listSessions()).toEqual([]);
    expect((await new ApiClient(base).leaderboard("7d", null)).entries).toHaveLength(0);

    // Nothing changes when there is nothing new.
    pulled = 0;
    await b.sync();
    expect(pulled).toBe(0);
    a.stop();
    b.stop();
  });
});
