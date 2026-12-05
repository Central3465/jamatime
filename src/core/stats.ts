import { addDays, dayKey, startOfDay, startOfMonth, startOfWeek, addMonths, type WeekStart } from "./time";
import type { GoalPeriod, InstrumentId, PracticeGoal, SessionSegment } from "./types";

/**
 * Statistics derived from session segments. Like Hackatime's dashboard
 * rollups, nothing here is stored: it's recomputed from the authoritative
 * segments, so editing a session immediately corrects every chart.
 */

type SegmentLike = Pick<SessionSegment, "instrumentId" | "startedAt" | "endedAt" | "durationSeconds">;

/** seconds keyed by day ("YYYY-MM-DD") then instrument. */
export type DailyBreakdown = Map<string, Map<InstrumentId | null, number>>;

/**
 * Splits each segment's active duration across the local days its wall-clock
 * span touches, proportionally to overlap (a 23:50–00:20 segment counts on
 * both days).
 */
export function dailyBreakdown(segments: readonly SegmentLike[]): DailyBreakdown {
  const out: DailyBreakdown = new Map();
  const add = (key: string, inst: InstrumentId | null, secs: number) => {
    if (secs <= 0) return;
    let m = out.get(key);
    if (!m) out.set(key, (m = new Map()));
    m.set(inst, (m.get(inst) ?? 0) + secs);
  };
  for (const s of segments) {
    const span = s.endedAt - s.startedAt;
    if (span <= 0) {
      add(dayKey(s.startedAt), s.instrumentId, s.durationSeconds);
      continue;
    }
    let cursor = s.startedAt;
    while (cursor < s.endedAt) {
      const dayEnd = addDays(startOfDay(cursor), 1);
      const sliceEnd = Math.min(dayEnd, s.endedAt);
      add(dayKey(cursor), s.instrumentId, (s.durationSeconds * (sliceEnd - cursor)) / span);
      cursor = sliceEnd;
    }
  }
  return out;
}

export function dayTotal(breakdown: DailyBreakdown, key: string): number {
  let t = 0;
  for (const v of breakdown.get(key)?.values() ?? []) t += v;
  return t;
}

export function sumRange(
  breakdown: DailyBreakdown,
  from: number,
  to: number,
  instrumentId?: InstrumentId | null,
): number {
  let total = 0;
  for (let d = startOfDay(from); d < to; d = addDays(d, 1)) {
    const m = breakdown.get(dayKey(d));
    if (!m) continue;
    if (instrumentId === undefined) for (const v of m.values()) total += v;
    else total += m.get(instrumentId) ?? 0;
  }
  return total;
}

export interface DaySeriesPoint {
  key: string;
  start: number;
  total: number;
  byInstrument: Map<InstrumentId | null, number>;
}

export function daySeries(breakdown: DailyBreakdown, from: number, days: number): DaySeriesPoint[] {
  const out: DaySeriesPoint[] = [];
  let d = startOfDay(from);
  for (let i = 0; i < days; i++, d = addDays(d, 1)) {
    const key = dayKey(d);
    const m = breakdown.get(key) ?? new Map();
    let total = 0;
    for (const v of m.values()) total += v;
    out.push({ key, start: d, total, byInstrument: m });
  }
  return out;
}

export interface BucketPoint {
  label: string;
  start: number;
  total: number;
}

export function weekSeries(breakdown: DailyBreakdown, now: number, weeks: number, weekStart: WeekStart): BucketPoint[] {
  const out: BucketPoint[] = [];
  const thisWeek = startOfWeek(now, weekStart);
  for (let i = weeks - 1; i >= 0; i--) {
    const start = addDays(thisWeek, -7 * i);
    const end = addDays(start, 7);
    const d = new Date(start * 1000);
    out.push({ label: `${d.getDate()}/${d.getMonth() + 1}`, start, total: sumRange(breakdown, start, end) });
  }
  return out;
}

export function monthSeries(breakdown: DailyBreakdown, now: number, months: number): BucketPoint[] {
  const out: BucketPoint[] = [];
  const thisMonth = startOfMonth(now);
  for (let i = months - 1; i >= 0; i--) {
    const start = addMonths(thisMonth, -i);
    const end = addMonths(start, 1);
    const label = new Date(start * 1000).toLocaleString(undefined, { month: "short" });
    out.push({ label, start, total: sumRange(breakdown, start, end) });
  }
  return out;
}

export function totalsByInstrument(segments: readonly SegmentLike[]): Map<InstrumentId | null, number> {
  const out = new Map<InstrumentId | null, number>();
  for (const s of segments) out.set(s.instrumentId, (out.get(s.instrumentId) ?? 0) + s.durationSeconds);
  return out;
}

export interface StreakInfo {
  current: number;
  longest: number;
  /** Whether today already counts toward the streak. */
  todayCounts: boolean;
}

/**
 * A day counts toward a streak when at least `minSeconds` were practised
 * (Hackatime uses 15 minutes of coding; JamTime defaults to 10 minutes and
 * makes it configurable). The current streak survives until the end of today
 * even if today has no practice yet.
 */
export function streaks(breakdown: DailyBreakdown, now: number, minSeconds: number): StreakInfo {
  const qualifies = (ts: number) => dayTotal(breakdown, dayKey(ts)) >= minSeconds;
  const today = startOfDay(now);
  const todayCounts = qualifies(today);
  let current = 0;
  let d = todayCounts ? today : addDays(today, -1);
  while (qualifies(d) && current < 5000) {
    current++;
    d = addDays(d, -1);
  }
  const keys = [...breakdown.keys()].filter((k) => dayTotal(breakdown, k) >= minSeconds).sort();
  let longest = 0;
  let run = 0;
  let prevTs: number | null = null;
  for (const k of keys) {
    const [y, m, day] = k.split("-").map(Number);
    const ts = new Date(y, m - 1, day).getTime() / 1000;
    run = prevTs !== null && dayKey(addDays(prevTs, 1)) === k ? run + 1 : 1;
    longest = Math.max(longest, run);
    prevTs = ts;
  }
  return { current, longest: Math.max(longest, current), todayCounts };
}

export function periodRange(period: GoalPeriod, now: number, weekStart: WeekStart): [number, number] {
  switch (period) {
    case "day":
      return [startOfDay(now), addDays(startOfDay(now), 1)];
    case "week": {
      const s = startOfWeek(now, weekStart);
      return [s, addDays(s, 7)];
    }
    case "month": {
      const s = startOfMonth(now);
      return [s, addMonths(s, 1)];
    }
  }
}

export interface GoalProgress {
  goal: PracticeGoal;
  doneSeconds: number;
  ratio: number;
  complete: boolean;
  periodStart: number;
  periodEnd: number;
}

export function goalProgress(
  goal: PracticeGoal,
  breakdown: DailyBreakdown,
  now: number,
  weekStart: WeekStart,
): GoalProgress {
  const [from, to] = periodRange(goal.period, now, weekStart);
  const doneSeconds = sumRange(breakdown, from, to, goal.instrumentId ?? undefined);
  const ratio = goal.targetSeconds > 0 ? doneSeconds / goal.targetSeconds : 0;
  return { goal, doneSeconds, ratio, complete: ratio >= 1, periodStart: from, periodEnd: to };
}

/** Practice time per hour of day (0–23), for "when do I practise" charts. */
export function hourOfDayProfile(segments: readonly SegmentLike[]): number[] {
  const out = new Array(24).fill(0);
  for (const s of segments) {
    const span = Math.max(1, s.endedAt - s.startedAt);
    let cursor = s.startedAt;
    while (cursor < s.endedAt) {
      const d = new Date(cursor * 1000);
      const hourEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime() / 1000;
      const sliceEnd = Math.min(hourEnd, s.endedAt);
      out[d.getHours()] += (s.durationSeconds * (sliceEnd - cursor)) / span;
      cursor = sliceEnd;
    }
  }
  return out;
}
