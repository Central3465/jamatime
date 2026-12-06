/** Local-time calendar helpers. All inputs/outputs are epoch seconds unless noted. */

export type WeekStart = 0 | 1; // 0 = Sunday, 1 = Monday

export function startOfDay(ts: number): number {
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}

/** Adds calendar days in local time (DST-safe, unlike adding 86400 s). */
export function addDays(ts: number, days: number): number {
  const d = new Date(ts * 1000);
  d.setDate(d.getDate() + days);
  return d.getTime() / 1000;
}

export function startOfWeek(ts: number, weekStart: WeekStart = 1): number {
  const d = new Date(startOfDay(ts) * 1000);
  const diff = (d.getDay() - weekStart + 7) % 7;
  d.setDate(d.getDate() - diff);
  return d.getTime() / 1000;
}

export function startOfMonth(ts: number): number {
  const d = new Date(ts * 1000);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000;
}

export function addMonths(ts: number, months: number): number {
  const d = new Date(ts * 1000);
  return new Date(d.getFullYear(), d.getMonth() + months, 1).getTime() / 1000;
}

/** "YYYY-MM-DD" in local time. */
export function dayKey(ts: number): string {
  const d = new Date(ts * 1000);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function parseDayKey(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime() / 1000;
}

/** "1h 05m", "12m", "45s". */
export function formatDuration(seconds: number, opts: { seconds?: boolean } = {}): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return opts.seconds ? `${m}m ${String(sec).padStart(2, "0")}s` : `${m}m`;
  return `${sec}s`;
}

/** "01:02:03" clock style for live counters. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "12.5h" for big totals; under an hour falls back to minutes ("0.0h" says nothing). */
export function formatHours(seconds: number): string {
  if (seconds < 3600) return formatDuration(seconds);
  const h = seconds / 3600;
  return h >= 100 ? `${Math.round(h)}h` : `${h.toFixed(1)}h`;
}
