import { describe, expect, it } from "vitest";
import { deriveSegments, durationsByInstrument, totalDuration } from "../src/core/durations";
import { hb, run } from "./helpers";

const opts = { timeoutSeconds: 15 };
const T0 = 1_760_000_000;

describe("deriveSegments", () => {
  it("counts continuous playing from first to last heartbeat", () => {
    expect(totalDuration(run(T0, T0 + 600, "flute"), opts)).toBe(600);
  });

  it("first heartbeat contributes zero; a lone heartbeat yields nothing", () => {
    expect(deriveSegments([hb(T0, "piano")], opts)).toEqual([]);
  });

  it("does not count silence longer than the timeout", () => {
    const beats = [...run(T0, T0 + 60, "flute"), ...run(T0 + 300, T0 + 360, "flute")];
    const segs = deriveSegments(beats, opts);
    expect(segs).toHaveLength(2);
    expect(totalDuration(beats, opts)).toBe(120);
  });

  it("tracks flute → piano → flute switching (the README example)", () => {
    const flute1 = run(T0, T0 + 1800, "flute");
    // The tracker writes a closing heartbeat for the old instrument and an
    // opening one for the new instrument at the change time.
    const piano = run(T0 + 1800, T0 + 3000, "piano");
    const flute2 = run(T0 + 3000, T0 + 3600, "flute");
    const by = durationsByInstrument([...flute1, ...piano, ...flute2], opts);
    expect(by.get("flute")).toBe(1800 + 600);
    expect(by.get("piano")).toBe(1200);
    const segs = deriveSegments([...flute1, ...piano, ...flute2], opts);
    expect(segs.map((s) => s.instrumentId)).toEqual(["flute", "piano", "flute"]);
  });

  it("ignores duplicate heartbeats (same fields hash)", () => {
    const beats = run(T0, T0 + 100, "violin");
    const dupes = beats.map((b) => ({ ...b, id: b.id + "-dup" }));
    expect(totalDuration([...beats, ...dupes], opts)).toBe(100);
  });

  it("is independent of input order", () => {
    const beats = run(T0, T0 + 100, "cello");
    expect(totalDuration([...beats].reverse(), opts)).toBe(100);
  });

  it("an explicit paused heartbeat ends the span", () => {
    const beats = [hb(T0, "drums"), hb(T0 + 10, "drums"), hb(T0 + 12, "drums", { status: "paused" }), hb(T0 + 14, "drums")];
    expect(totalDuration(beats, opts)).toBe(10);
  });

  it("discards invalid timestamps", () => {
    const beats = [hb(NaN, "drums"), hb(-5, "drums"), ...run(T0, T0 + 10, "drums")];
    expect(totalDuration(beats, opts)).toBe(10);
  });

  it("keeps unidentified (null) instrument time separate", () => {
    const by = durationsByInstrument(run(T0, T0 + 50, null), opts);
    expect(by.get(null)).toBe(50);
  });
});
