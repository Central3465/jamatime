import type { FraudSignal } from "../src/core/api";
import type { Db, Row } from "./db";
import { VERIFY_TIMEOUT_SECONDS } from "./verify";

/**
 * Heuristics that help an admin decide whether an account's practice time is
 * genuine — the same job as Hackatime's admin heartbeat review. They are
 * *signals for a human*, never automatic bans: every one of them has an
 * innocent explanation in some situation, and the detail text says what to
 * look at in the heartbeat explorer.
 *
 * The real JamTime tracker produces noisy, irregular data (classifier
 * confidence and input level vary every window; heartbeats are timestamped at
 * the last audible moment). Scripts that fabricate heartbeats tend to be too
 * regular, run impossibly long, or overlap across devices.
 */
export const KNOWN_DETECTORS = ["yamnet-mediapipe/1"];

/** Only the most recent window is scanned so the check stays fast on long histories. */
const LOOKBACK_DAYS = 90;

const std = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const fmtH = (s: number) => `${(s / 3600).toFixed(1)} h`;

export function fraudSignals(db: Db, userId: string, now = Date.now() / 1000): FraudSignal[] {
  const out: FraudSignal[] = [];
  const since = now - LOOKBACK_DAYS * 86400;
  const hbs = db
    .prepare(
      `SELECT time, received_at, status, source, confidence, level_db, device, detector, instrument_id, verified_seconds
       FROM heartbeats WHERE user_id = ? AND time >= ? ORDER BY time, client_id`,
    )
    .all(userId, since) as Row[];
  if (hbs.length === 0) return out;

  const autoPlaying = hbs.filter((h) => h.status === "playing" && h.source === "auto");

  // 1. Classifier output that never changes.
  if (autoPlaying.length >= 60) {
    const conf = autoPlaying.map((h) => Number(h.confidence));
    const sd = std(conf);
    if (sd < 0.005) {
      out.push({
        id: "uniform-confidence",
        severity: "high",
        title: "Classifier confidence never varies",
        detail: `${autoPlaying.length} automatic heartbeats share almost the same confidence (σ = ${sd.toFixed(4)}). Real detections fluctuate from window to window.`,
      });
    }
    const levels = autoPlaying.map((h) => h.level_db).filter((v) => v != null).map(Number);
    if (levels.length < autoPlaying.length * 0.5) {
      out.push({
        id: "missing-level",
        severity: "warn",
        title: "Input level missing",
        detail: `${autoPlaying.length - levels.length} of ${autoPlaying.length} automatic heartbeats have no input level. The JamTime tracker always reports one.`,
      });
    } else if (levels.length >= 60 && std(levels) < 0.05) {
      out.push({
        id: "constant-level",
        severity: "high",
        title: "Input level is constant",
        detail: `Microphone level stays at ${levels[0].toFixed(1)} dBFS across ${levels.length} heartbeats. A live instrument's level always moves.`,
      });
    }
  }

  // 2. Metronome-perfect heartbeat spacing (per device).
  const gapsByDevice = new Map<string, number[]>();
  const lastByDevice = new Map<string, Row>();
  for (const h of hbs) {
    const d = String(h.device);
    const prev = lastByDevice.get(d);
    if (prev && prev.status === "playing" && h.status === "playing") {
      const g = Number(h.time) - Number(prev.time);
      if (g > 0.5 && g <= VERIFY_TIMEOUT_SECONDS) {
        const arr = gapsByDevice.get(d) ?? [];
        arr.push(g);
        gapsByDevice.set(d, arr);
      }
    }
    lastByDevice.set(d, h);
  }
  for (const [device, gaps] of gapsByDevice) {
    if (gaps.length >= 100 && std(gaps) < 0.01) {
      out.push({
        id: `regular-intervals:${device}`,
        severity: "warn",
        title: "Machine-perfect heartbeat intervals",
        detail: `Device “${device || "unknown"}” sent ${gaps.length} heartbeats spaced exactly ${gaps[0].toFixed(3)} s apart (σ = ${std(gaps).toFixed(4)} s). The tracker's timing normally jitters by tens of milliseconds.`,
      });
    }
  }

  // 3. Unknown detector.
  const detectors = new Map<string, number>();
  for (const h of hbs) if (h.source === "auto") detectors.set(String(h.detector), (detectors.get(String(h.detector)) ?? 0) + 1);
  for (const [det, n] of detectors) {
    if (!KNOWN_DETECTORS.includes(det)) {
      out.push({
        id: `unknown-detector:${det}`,
        severity: "warn",
        title: "Unrecognised detector",
        detail: `${n} automatic heartbeats claim detector “${det}”, which no JamTime release sends.`,
      });
    }
  }

  // 4. Practising on several devices at once.
  const minuteDevices = new Map<number, Set<string>>();
  for (const h of hbs) {
    if (h.status !== "playing" || Number(h.verified_seconds) <= 0) continue;
    const m = Math.floor(Number(h.time) / 60);
    const set = minuteDevices.get(m) ?? new Set();
    set.add(String(h.device));
    minuteDevices.set(m, set);
  }
  const overlapMinutes = [...minuteDevices.values()].filter((s) => s.size > 1).length;
  if (overlapMinutes >= 10) {
    out.push({
      id: "device-overlap",
      severity: overlapMinutes >= 60 ? "high" : "warn",
      title: "Simultaneous practice on several devices",
      detail: `${overlapMinutes} minutes have verified heartbeats from two or more devices at once. Overlapping time is only counted once, but this pattern often means a replay or script.`,
    });
  }

  // 5. Impossibly long unbroken runs, and very long days.
  let run = 0;
  let longest = 0;
  let longestEnd = 0;
  const byDay = new Map<number, number>();
  for (const h of hbs) {
    const v = Number(h.verified_seconds);
    if (v > 0) {
      run += v;
      if (run > longest) {
        longest = run;
        longestEnd = Number(h.time);
      }
      const day = Math.floor(Number(h.time) / 86400);
      byDay.set(day, (byDay.get(day) ?? 0) + v);
    } else if (h.status === "paused" || run > 0) {
      // A zero-credit playing heartbeat starts a new run (gap over the timeout).
      run = 0;
    }
  }
  if (longest >= 4 * 3600) {
    out.push({
      id: "long-run",
      severity: longest >= 8 * 3600 ? "high" : "warn",
      title: "Very long unbroken playing",
      detail: `${fmtH(longest)} without a single pause, ending ${new Date(longestEnd * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC. Musicians stop between pieces; the grace period ends a span after a few seconds of silence.`,
    });
  }
  const [worstDay, worstSecs] = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  if (worstSecs >= 8 * 3600) {
    out.push({
      id: "long-day",
      severity: worstSecs >= 12 * 3600 ? "high" : "warn",
      title: "Extremely long practice day",
      detail: `${fmtH(worstSecs)} verified on ${new Date(worstDay * 86400 * 1000).toISOString().slice(0, 10)} (UTC).`,
    });
  }

  // 6. Heartbeats uploaded long after they happened.
  const late = hbs.filter((h) => Number(h.received_at) - Number(h.time) > 7 * 86400).length;
  if (late > 0) {
    out.push({
      id: "backdated",
      severity: "info",
      title: "Late uploads",
      detail: `${late} heartbeats arrived more than a week after their timestamp. Normal for a device that was offline, or for history uploaded when an account is first linked; suspicious if it keeps happening.`,
    });
  }

  // 7. Mostly-unconvincing detections.
  const identified = autoPlaying.filter((h) => h.instrument_id != null);
  if (identified.length >= 60) {
    const avg = identified.reduce((a, h) => a + Number(h.confidence), 0) / identified.length;
    if (avg < 0.15) {
      out.push({
        id: "low-confidence",
        severity: "info",
        title: "Low detection confidence",
        detail: `Average confidence ${Math.round(avg * 100)}% across ${identified.length} heartbeats. Could be a poor microphone or a non-instrument sound source.`,
      });
    }
  }

  // 8. Heavy manual logging (doesn't affect the leaderboard, but worth knowing).
  const m = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN source = 'manual' THEN duration_seconds END), 0) AS manual, COALESCE(SUM(duration_seconds), 0) AS total
       FROM sessions WHERE user_id = ? AND deleted_at IS NULL`,
    )
    .get(userId) as Row;
  if (Number(m.manual) > 10 * 3600 && Number(m.manual) > Number(m.total) * 0.5) {
    out.push({
      id: "manual-heavy",
      severity: "info",
      title: "Mostly manual sessions",
      detail: `${fmtH(Number(m.manual))} of ${fmtH(Number(m.total))} were logged by hand. Manual time never counts toward the leaderboard.`,
    });
  }

  const rank = { high: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
