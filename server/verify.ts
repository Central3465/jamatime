import type { Db, Row } from "./db";

/**
 * Verified practice time — the number the leaderboard ranks.
 *
 * It's Hackatime's duration rule applied server-side to everything an account
 * has sent, merged across all its devices and sessions:
 *  - order the account's heartbeats by (time, id), a pause after a playing
 *    heartbeat with the same timestamp;
 *  - a `playing` heartbeat adds the gap since the previous heartbeat when that
 *    one was also `playing` and the gap is ≤ the timeout;
 *  - a `paused` heartbeat adds nothing and breaks the chain.
 *
 * Because the timeline is merged, running two devices at once (or replaying
 * the same practice twice) can't count the same minute twice. Heartbeats of
 * sessions the user deleted, or an admin voided, are skipped.
 *
 * The result is stored per heartbeat (`verified_seconds`), so any window sum
 * is a single indexed SUM — exact to the heartbeat, no rollup tables.
 *
 * Manual sessions have no heartbeats and so never count toward it.
 */

/**
 * Longest gap still counted. The app's own timeout is the larger of its
 * setting (≤120 s) and heartbeat interval + grace period + 2 (≤62 s); explicit
 * `paused` heartbeats end spans anyway, so 65 s matches the app's defaults
 * while staying well below Hackatime's 2 minutes.
 */
export const VERIFY_TIMEOUT_SECONDS = 65;

interface HbRow {
  rowid_: number;
  time: number;
  status: string;
  verified_seconds: number;
  valid: number;
}

/**
 * Recomputes `verified_seconds` for the account's heartbeats whose value may
 * depend on anything in [from, to]. Returns how many rows changed.
 */
export function recomputeVerified(db: Db, userId: string, from: number, to: number): number {
  const T = VERIFY_TIMEOUT_SECONDS;
  const prevRow = db
    .prepare(
      `SELECT h.time, h.status FROM heartbeats h
       JOIN sessions s ON s.user_id = h.user_id AND s.id = h.session_id
       WHERE h.user_id = ? AND h.time < ? AND s.deleted_at IS NULL AND s.voided_at IS NULL
       ORDER BY h.time DESC, (h.status = 'paused') DESC, h.client_id DESC LIMIT 1`,
    )
    .get(userId, from) as Row | undefined;

  const rows = db
    .prepare(
      `SELECT h.rowid_, h.time, h.status, h.verified_seconds,
              (s.deleted_at IS NULL AND s.voided_at IS NULL) AS valid
       FROM heartbeats h JOIN sessions s ON s.user_id = h.user_id AND s.id = h.session_id
       WHERE h.user_id = ? AND h.time >= ? AND h.time <= ?
       ORDER BY h.time, (h.status = 'paused'), h.client_id`,
    )
    .all(userId, from, to + T) as unknown as HbRow[];

  const update = db.prepare(`UPDATE heartbeats SET verified_seconds = ? WHERE rowid_ = ?`);
  let prev: { time: number; status: string } | null = prevRow ? { time: Number(prevRow.time), status: String(prevRow.status) } : null;
  let changed = 0;
  for (const r of rows) {
    let v = 0;
    if (Number(r.valid) === 1) {
      if (r.status === "playing" && prev && prev.status === "playing") {
        const gap = r.time - prev.time;
        if (gap >= 0 && gap <= T) v = gap;
      }
      prev = { time: r.time, status: r.status };
    }
    if (Math.abs(v - r.verified_seconds) > 1e-9) {
      update.run(v, r.rowid_);
      changed++;
    }
  }
  return changed;
}

/** Recompute around every heartbeat of a session (after delete/restore/void). */
export function recomputeSession(db: Db, userId: string, sessionId: string): number {
  const r = db
    .prepare(`SELECT MIN(time) AS a, MAX(time) AS b FROM heartbeats WHERE user_id = ? AND session_id = ?`)
    .get(userId, sessionId) as Row | undefined;
  if (!r || r.a == null) return 0;
  return recomputeVerified(db, userId, Number(r.a), Number(r.b));
}

/** Full rebuild for one account (admin tool / tests). */
export function recomputeAll(db: Db, userId: string): number {
  return recomputeVerified(db, userId, 0, 4e9);
}
