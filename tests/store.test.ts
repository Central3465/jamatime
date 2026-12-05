import { beforeEach, describe, expect, it } from "vitest";
import { openSqlJs } from "../src/db/drivers/sqljs";
import { Store, ValidationError } from "../src/db/store";
import { hb, run } from "./helpers";

const T0 = Math.floor(Date.now() / 1000) - 7200;
let store: Store;

beforeEach(async () => {
  store = await Store.open(await openSqlJs(), { device: "test", platform: "test" });
});

describe("Store", () => {
  it("migrates and seeds built-in instruments", async () => {
    const ids = (await store.listInstruments()).map((i) => i.id).sort();
    expect(ids).toEqual(["cello", "drums", "flute", "guitar", "piano", "saxophone", "trumpet", "violin"]);
    // Re-opening is idempotent.
    const counts = await store.counts();
    expect(counts.instruments).toBe(8);
  });

  it("enforces foreign keys", async () => {
    await expect(store.insertHeartbeats([hb(T0, "flute", { sessionId: "missing" })])).rejects.toThrow(/FOREIGN KEY/);
  });

  it("dedupes heartbeats by fields hash and rebuilds sessions idempotently", async () => {
    await store.createSession("s1", T0);
    const beats = [...run(T0, T0 + 600, "flute"), ...run(T0 + 600, T0 + 900, "piano")];
    expect(await store.insertHeartbeats(beats)).toEqual({ inserted: beats.length, duplicates: 0 });
    const replay = beats.map((b) => ({ ...b, id: b.id + "-replay" }));
    expect(await store.insertHeartbeats(replay)).toEqual({ inserted: 0, duplicates: beats.length });
    await store.rebuildSession("s1", 15);
    const again = await store.rebuildSession("s1", 15);
    expect(again!.durationSeconds).toBe(900);
    const s = (await store.getSession("s1"))!;
    expect(s.segments.map((g) => [g.instrumentId, g.durationSeconds])).toEqual([
      ["flute", 600],
      ["piano", 300],
    ]);
    expect(s.primaryInstrumentId).toBe("flute");
  });

  it("finalizes sessions and drops empty ones", async () => {
    await store.createSession("s1", T0);
    await store.insertHeartbeats(run(T0, T0 + 120, "violin"));
    expect((await store.finalizeSession("s1", 15))!.status).toBe("completed");
    await store.createSession("s2", T0 + 1000);
    await store.insertHeartbeats([hb(T0 + 1000, "violin", { sessionId: "s2" })]);
    expect(await store.finalizeSession("s2", 15)).toBeNull();
    expect(await store.getSession("s2")).toBeNull();
    expect(await store.activeSessions()).toEqual([]);
  });

  it("applies manual corrections to heartbeats", async () => {
    await store.createSession("s1", T0);
    await store.insertHeartbeats(run(T0, T0 + 300, "violin"));
    const changed = await store.correctHeartbeats("s1", T0, T0 + 300, "cello", 15);
    expect(changed).toBe(61);
    const s = (await store.getSession("s1"))!;
    expect(s.primaryInstrumentId).toBe("cello");
    expect(s.source).toBe("mixed");
  });

  it("edits sessions with validation and marks them edited", async () => {
    await store.createSession("s1", T0);
    await store.insertHeartbeats(run(T0, T0 + 300, "violin"));
    await store.finalizeSession("s1", 15);
    const s = (await store.getSession("s1"))!;
    const seg = s.segments[0];
    await expect(
      store.updateSessionSegments("s1", [{ ...seg, durationSeconds: 99999 }]),
    ).rejects.toBeInstanceOf(ValidationError);
    const edited = await store.updateSessionSegments("s1", [{ ...seg, instrumentId: "cello" }]);
    expect(edited.edited).toBe(true);
    expect(edited.segments[0].source).toBe("corrected");
    // Edited sessions are no longer re-derived from heartbeats.
    await store.rebuildSession("s1", 15);
    expect((await store.getSession("s1"))!.primaryInstrumentId).toBe("cello");
  });

  it("adds manual sessions and filters history by instrument", async () => {
    await store.addManualSession({ instrumentId: "drums", startedAt: T0, durationSeconds: 1800, note: "Groove work" });
    await store.addManualSession({ instrumentId: "piano", startedAt: T0 + 3600, durationSeconds: 600 });
    const drums = await store.listSessions({ instrumentId: "drums" });
    expect(drums).toHaveLength(1);
    expect(drums[0].notes[0].body).toBe("Groove work");
    expect(drums[0].source).toBe("manual");
    expect(await store.listSessions()).toHaveLength(2);
    await expect(store.addManualSession({ instrumentId: "drums", startedAt: T0, durationSeconds: 5 })).rejects.toThrow();
  });

  it("validates goals", async () => {
    await store.createGoal({ period: "day", targetSeconds: 1800, instrumentId: null });
    await expect(store.createGoal({ period: "day", targetSeconds: 1800, instrumentId: null })).rejects.toThrow(/already exists/);
    await expect(store.createGoal({ period: "day", targetSeconds: 90000, instrumentId: null })).rejects.toThrow();
    expect(await store.listGoals()).toHaveLength(1);
  });

  it("round-trips settings with validation", async () => {
    await store.updateSettings({ sensitivity: 0.8, theme: "light" });
    expect((await store.getSettings()).sensitivity).toBe(0.8);
    await expect(store.updateSettings({ sensitivity: 4 })).rejects.toThrow();
  });

  it("exports and re-imports a JSON backup without duplicating data", async () => {
    await store.addManualSession({ instrumentId: "flute", startedAt: T0, durationSeconds: 600 });
    const backup = await store.exportJson();
    const other = await Store.open(await openSqlJs());
    await other.importJson(backup);
    await other.importJson(backup);
    expect(await other.listSessions()).toHaveLength(1);
  });
});
