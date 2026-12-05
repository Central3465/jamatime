import { describe, expect, it } from "vitest";
import { dailyBreakdown, dayTotal, goalProgress, streaks, sumRange } from "../src/core/stats";
import { summarizeSession } from "../src/core/sessionizer";
import { addDays, dayKey, startOfDay } from "../src/core/time";
import { run } from "./helpers";

const seg = (start: number, secs: number, inst = "piano") => ({
  instrumentId: inst,
  startedAt: start,
  endedAt: start + secs,
  durationSeconds: secs,
});

describe("dailyBreakdown", () => {
  it("splits a segment that crosses midnight across both days", () => {
    const midnight = startOfDay(1_760_000_000) + 86400;
    const b = dailyBreakdown([seg(midnight - 600, 1200)]);
    expect(dayTotal(b, dayKey(midnight - 1))).toBeCloseTo(600);
    expect(dayTotal(b, dayKey(midnight))).toBeCloseTo(600);
  });
});

describe("streaks", () => {
  const now = startOfDay(1_760_000_000) + 12 * 3600;
  it("counts consecutive qualifying days ending yesterday when today is empty", () => {
    const segs = [1, 2, 3].map((d) => seg(addDays(startOfDay(now), -d) + 3600, 900));
    const s = streaks(dailyBreakdown(segs), now, 600);
    expect(s).toEqual({ current: 3, longest: 3, todayCounts: false });
  });
  it("breaks on a day below the threshold and remembers the longest run", () => {
    const segs = [
      seg(startOfDay(now) + 3600, 900),
      seg(addDays(startOfDay(now), -1) + 3600, 100), // too short
      ...[2, 3, 4, 5].map((d) => seg(addDays(startOfDay(now), -d) + 3600, 900)),
    ];
    const s = streaks(dailyBreakdown(segs), now, 600);
    expect(s.current).toBe(1);
    expect(s.longest).toBe(4);
  });
});

describe("goals", () => {
  it("measures weekly progress for one instrument", () => {
    const now = startOfDay(1_760_000_000) + 12 * 3600;
    const b = dailyBreakdown([seg(now - 3600, 1800, "flute"), seg(now - 7200, 1800, "piano")]);
    const goal = {
      id: "g", userId: "local", period: "week" as const, targetSeconds: 3600,
      instrumentId: "flute", active: true, createdAt: 0, updatedAt: 0,
    };
    const p = goalProgress(goal, b, now, 1);
    expect(p.doneSeconds).toBeCloseTo(1800);
    expect(p.ratio).toBeCloseTo(0.5);
    expect(sumRange(b, p.periodStart, p.periodEnd)).toBeCloseTo(3600);
  });
});

describe("summarizeSession", () => {
  it("picks the instrument with most time as primary", () => {
    const T0 = 1_760_000_000;
    const s = summarizeSession("s1", [...run(T0, T0 + 100, "flute"), ...run(T0 + 100, T0 + 400, "piano")], {
      timeoutSeconds: 15,
    })!;
    expect(s.primaryInstrumentId).toBe("piano");
    expect(s.durationSeconds).toBe(400);
    expect(s.segments).toHaveLength(2);
    expect(s.source).toBe("auto");
  });
});

describe("absorbShortUnidentified", () => {
  it("credits a short unidentified lead-in to the instrument that follows", () => {
    const T0 = 1_760_000_000;
    const s = summarizeSession("s1", [...run(T0, T0 + 4, null, 2), ...run(T0 + 4, T0 + 100, "violin")], { timeoutSeconds: 15 })!;
    expect(s.segments.map((g) => g.instrumentId)).toEqual(["violin"]);
    expect(s.segments[0].startedAt).toBe(T0);
    expect(s.durationSeconds).toBe(99); // violin beats every 5 s end at +99 s
  });
  it("keeps long unidentified stretches", () => {
    const T0 = 1_760_000_000;
    const s = summarizeSession("s1", [...run(T0, T0 + 60, null), ...run(T0 + 60, T0 + 100, "violin")], { timeoutSeconds: 15 })!;
    expect(s.segments.map((g) => g.instrumentId)).toEqual([null, "violin"]);
  });
});
