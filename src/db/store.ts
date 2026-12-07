import { builtinInstrumentRecords } from "../core/instruments";
import { LOCAL_USER_ID, nowSeconds, uuid } from "../core/ids";
import { summarizeSegments, summarizeSession } from "../core/sessionizer";
import { DEFAULT_SETTINGS, isValidSetting, type AppSettings } from "../core/settings";
import type {
  GoalPeriod,
  Instrument,
  InstrumentFamily,
  PracticeEvent,
  PracticeEventType,
  PracticeGoal,
  PracticeHeartbeat,
  PracticeNote,
  PracticeSession,
  SessionSegment,
  SessionWithSegments,
} from "../core/types";
import type { SyncHeartbeat, SyncInstrument, SyncPullResponse, SyncRequest, SyncSession } from "../core/api";
import type { SqlDriver, SqlExecutor, SqlValue } from "./driver";
import { migrate } from "./migrations";

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new ValidationError(message);
}

type Row = Record<string, unknown>;
const n = (v: unknown) => (v == null ? null : Number(v));
const s = (v: unknown) => (v == null ? null : String(v));

const mapInstrument = (r: Row): Instrument => ({
  id: String(r.id),
  name: String(r.name),
  family: r.family as InstrumentFamily,
  color: String(r.color),
  modelLabels: JSON.parse(String(r.model_labels ?? "[]")),
  enabled: Number(r.enabled) === 1,
  minConfidence: n(r.min_confidence),
  isBuiltin: Number(r.is_builtin) === 1,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

const mapSession = (r: Row): PracticeSession => ({
  id: String(r.id),
  userId: String(r.user_id),
  primaryInstrumentId: s(r.primary_instrument_id),
  startedAt: Number(r.started_at),
  endedAt: Number(r.ended_at),
  durationSeconds: Number(r.duration_seconds),
  avgConfidence: n(r.avg_confidence),
  source: r.source as PracticeSession["source"],
  status: r.status as PracticeSession["status"],
  edited: Number(r.edited) === 1,
  device: String(r.device ?? ""),
  platform: String(r.platform ?? ""),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  deletedAt: n(r.deleted_at),
});

const mapSegment = (r: Row): SessionSegment => ({
  id: String(r.id),
  sessionId: String(r.session_id),
  instrumentId: s(r.instrument_id),
  startedAt: Number(r.started_at),
  endedAt: Number(r.ended_at),
  durationSeconds: Number(r.duration_seconds),
  avgConfidence: n(r.avg_confidence),
  heartbeatCount: Number(r.heartbeat_count),
  source: r.source as SessionSegment["source"],
});

const mapHeartbeat = (r: Row): PracticeHeartbeat => ({
  id: String(r.id),
  userId: String(r.user_id),
  sessionId: String(r.session_id),
  time: Number(r.time),
  instrumentId: s(r.instrument_id),
  confidence: Number(r.confidence),
  status: r.status as PracticeHeartbeat["status"],
  source: r.source as PracticeHeartbeat["source"],
  detector: String(r.detector),
  device: String(r.device ?? ""),
  platform: String(r.platform ?? ""),
  levelDb: n(r.level_db),
  segmentHint: Number(r.segment_hint ?? 0),
  fieldsHash: String(r.fields_hash),
  createdAt: Number(r.created_at),
});

const mapGoal = (r: Row): PracticeGoal => ({
  id: String(r.id),
  userId: String(r.user_id),
  period: r.period as GoalPeriod,
  targetSeconds: Number(r.target_seconds),
  instrumentId: s(r.instrument_id),
  active: Number(r.active) === 1,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

const mapNote = (r: Row): PracticeNote => ({
  id: String(r.id),
  sessionId: String(r.session_id),
  body: String(r.body),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

const mapEvent = (r: Row): PracticeEvent => ({
  id: String(r.id),
  userId: String(r.user_id),
  sessionId: s(r.session_id),
  time: Number(r.time),
  type: r.type as PracticeEventType,
  payload: JSON.parse(String(r.payload ?? "{}")),
});

export interface SessionQuery {
  from?: number;
  to?: number;
  instrumentId?: string | null;
  limit?: number;
  offset?: number;
  includeActive?: boolean;
}

export interface SegmentEdit {
  id?: string;
  instrumentId: string | null;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
}

export interface ManualSessionInput {
  instrumentId: string;
  startedAt: number;
  durationSeconds: number;
  note?: string;
}

export const MAX_GOALS = 12;
const HEX = /^#[0-9a-fA-F]{6}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * JamTime's local data API. Everything that mutates more than one row runs
 * in a transaction. Device/platform defaults come from the caller so the
 * store stays platform-agnostic.
 */
export class Store {
  readonly userId = LOCAL_USER_ID;

  private constructor(
    readonly driver: SqlDriver,
    private readonly device: { device: string; platform: string },
  ) {}

  static async open(driver: SqlDriver, device = { device: "unknown", platform: "unknown" }): Promise<Store> {
    await migrate(driver);
    const store = new Store(driver, device);
    await store.seed();
    return store;
  }

  private async seed() {
    const now = nowSeconds();
    await this.driver.transaction(async (tx) => {
      await tx.execute(
        `INSERT OR IGNORE INTO users (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
        [this.userId, DEFAULT_SETTINGS.displayName, now, now],
      );
      for (const i of builtinInstrumentRecords(now)) {
        await tx.execute(
          `INSERT OR IGNORE INTO instruments (id, name, family, color, model_labels, enabled, min_confidence, is_builtin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, NULL, 1, ?, ?)`,
          [i.id, i.name, i.family, i.color, JSON.stringify(i.modelLabels), now, now],
        );
      }
    });
  }

  // ---------------------------------------------------------------- settings

  async getSettings(): Promise<AppSettings> {
    const rows = await this.driver.select<Row>(`SELECT key, value FROM user_settings WHERE user_id = ?`, [this.userId]);
    const out: AppSettings = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      const key = String(r.key) as keyof AppSettings;
      try {
        const v = JSON.parse(String(r.value));
        if (isValidSetting(key, v)) (out as unknown as Record<string, unknown>)[key] = v;
      } catch {
        /* ignore corrupt value, default wins */
      }
    }
    return out;
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    const now = nowSeconds();
    await this.driver.transaction(async (tx) => {
      for (const [key, value] of Object.entries(patch)) {
        assert(isValidSetting(key as keyof AppSettings, value), `Invalid value for setting "${key}"`);
        await tx.execute(
          `INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          [this.userId, key, JSON.stringify(value), now],
        );
        if (key === "displayName") {
          await tx.execute(`UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`, [value as string, now, this.userId]);
        }
      }
    });
    return this.getSettings();
  }

  // ------------------------------------------------------------- instruments

  async listInstruments(opts: { includeDeleted?: boolean } = {}): Promise<Instrument[]> {
    const rows = await this.driver.select<Row>(
      `SELECT * FROM instruments ${opts.includeDeleted ? "" : "WHERE deleted_at IS NULL"} ORDER BY is_builtin DESC, name`,
    );
    return rows.map(mapInstrument);
  }

  async createInstrument(input: {
    id?: string;
    name: string;
    family: InstrumentFamily;
    color: string;
    modelLabels: string[];
  }): Promise<Instrument> {
    const name = input.name.trim();
    const id = input.id ?? slugify(name);
    assert(name.length >= 1 && name.length <= 60, "Instrument name must be 1–60 characters");
    assert(SLUG.test(id), "Instrument id must be a lowercase slug");
    assert(HEX.test(input.color), "Colour must be a #rrggbb hex value");
    const existing = await this.driver.select<Row>(`SELECT id, deleted_at FROM instruments WHERE id = ?`, [id]);
    assert(existing.length === 0 || existing[0].deleted_at != null, `An instrument with id "${id}" already exists`);
    const now = nowSeconds();
    await this.driver.execute(
      `INSERT INTO instruments (id, name, family, color, model_labels, enabled, min_confidence, is_builtin, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, 1, NULL, 0, ?, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, family = excluded.family, color = excluded.color,
         model_labels = excluded.model_labels, enabled = 1, updated_at = excluded.updated_at, deleted_at = NULL`,
      [id, name, input.family, input.color, JSON.stringify(input.modelLabels), now, now],
    );
    return (await this.getInstrument(id))!;
  }

  async getInstrument(id: string): Promise<Instrument | null> {
    const rows = await this.driver.select<Row>(`SELECT * FROM instruments WHERE id = ?`, [id]);
    return rows[0] ? mapInstrument(rows[0]) : null;
  }

  async updateInstrument(
    id: string,
    patch: Partial<Pick<Instrument, "name" | "color" | "enabled" | "minConfidence" | "modelLabels">>,
  ): Promise<Instrument> {
    const cur = await this.getInstrument(id);
    assert(cur, `Unknown instrument "${id}"`);
    const next = { ...cur, ...patch };
    assert(next.name.trim().length >= 1 && next.name.length <= 60, "Instrument name must be 1–60 characters");
    assert(HEX.test(next.color), "Colour must be a #rrggbb hex value");
    assert(
      next.minConfidence == null || (next.minConfidence >= 0 && next.minConfidence <= 1),
      "Confidence threshold must be between 0 and 1",
    );
    assert(Array.isArray(next.modelLabels) && next.modelLabels.every((l) => typeof l === "string"), "Invalid model labels");
    await this.driver.execute(
      `UPDATE instruments SET name = ?, color = ?, enabled = ?, min_confidence = ?, model_labels = ?, updated_at = ? WHERE id = ?`,
      [next.name.trim(), next.color, next.enabled ? 1 : 0, next.minConfidence, JSON.stringify(next.modelLabels), nowSeconds(), id],
    );
    return (await this.getInstrument(id))!;
  }

  async deleteInstrument(id: string): Promise<void> {
    const cur = await this.getInstrument(id);
    assert(cur, `Unknown instrument "${id}"`);
    assert(!cur.isBuiltin, "Built-in instruments can be disabled but not deleted");
    // Soft delete keeps history readable; segments keep pointing at the row.
    await this.driver.execute(`UPDATE instruments SET deleted_at = ?, enabled = 0, updated_at = ? WHERE id = ?`, [
      nowSeconds(),
      nowSeconds(),
      id,
    ]);
  }

  // -------------------------------------------------------------- heartbeats

  /**
   * Inserts heartbeats, silently skipping duplicates (unique fields_hash).
   * Returns how many were new.
   */
  async insertHeartbeats(heartbeats: PracticeHeartbeat[]): Promise<{ inserted: number; duplicates: number }> {
    if (heartbeats.length === 0) return { inserted: 0, duplicates: 0 };
    for (const hb of heartbeats) {
      assert(Number.isFinite(hb.time) && hb.time > 1e9 && hb.time < 4e9, "Heartbeat time out of range");
      assert(hb.confidence >= 0 && hb.confidence <= 1, "Heartbeat confidence must be within 0..1");
    }
    return this.driver.transaction(async (tx) => {
      let inserted = 0;
      for (const hb of heartbeats) {
        const r = await tx.execute(
          `INSERT OR IGNORE INTO practice_heartbeats
            (id, user_id, session_id, time, instrument_id, confidence, status, source, detector, device, platform, level_db, segment_hint, fields_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            hb.id, hb.userId, hb.sessionId, hb.time, hb.instrumentId, hb.confidence, hb.status, hb.source,
            hb.detector, hb.device, hb.platform, hb.levelDb, hb.segmentHint, hb.fieldsHash, hb.createdAt,
          ],
        );
        inserted += r.changes;
      }
      return { inserted, duplicates: heartbeats.length - inserted };
    });
  }

  async heartbeatsForSession(sessionId: string, ex: SqlExecutor = this.driver): Promise<PracticeHeartbeat[]> {
    const rows = await ex.select<Row>(`SELECT * FROM practice_heartbeats WHERE session_id = ? ORDER BY time, id`, [sessionId]);
    return rows.map(mapHeartbeat);
  }

  async lastHeartbeat(): Promise<PracticeHeartbeat | null> {
    const rows = await this.driver.select<Row>(
      `SELECT * FROM practice_heartbeats WHERE user_id = ? ORDER BY time DESC, id DESC LIMIT 1`,
      [this.userId],
    );
    return rows[0] ? mapHeartbeat(rows[0]) : null;
  }

  /**
   * Relabels heartbeats in [from, to] of a session (manual correction of an
   * automatic detection) and rebuilds the session. The fields hash is kept:
   * it identifies the original observation, so a late re-delivery of the
   * uncorrected heartbeat is still recognised as a duplicate.
   */
  async correctHeartbeats(
    sessionId: string,
    from: number,
    to: number,
    instrumentId: string,
    timeoutSeconds: number,
  ): Promise<number> {
    assert(await this.getInstrument(instrumentId), `Unknown instrument "${instrumentId}"`);
    const changed = await this.driver.transaction(async (tx) => {
      const r = await tx.execute(
        `UPDATE practice_heartbeats SET instrument_id = ?, source = 'corrected', synced = 0
         WHERE session_id = ? AND time >= ? AND time <= ? AND status = 'playing' AND (instrument_id IS NULL OR instrument_id <> ?)`,
        [instrumentId, sessionId, from, to, instrumentId],
      );
      await this.rebuildSessionTx(tx, sessionId, timeoutSeconds);
      await this.logEventTx(tx, "correction_applied", sessionId, { from, to, instrumentId, heartbeats: r.changes });
      return r.changes;
    });
    return changed;
  }

  /**
   * Deletes raw heartbeats of completed sessions older than the retention
   * window. With `keepUnsynced` (signed in to an account), heartbeats the
   * server hasn't received yet are kept until they are uploaded.
   */
  async pruneHeartbeats(retentionDays: number, opts: { keepUnsynced?: boolean } = {}): Promise<number> {
    const cutoff = nowSeconds() - retentionDays * 86400;
    const r = await this.driver.execute(
      `DELETE FROM practice_heartbeats WHERE time < ? ${opts.keepUnsynced ? "AND synced = 1" : ""}
       AND session_id IN (SELECT id FROM practice_sessions WHERE status = 'completed')`,
      [cutoff],
    );
    return r.changes;
  }

  // ---------------------------------------------------------------- sessions

  async createSession(id: string, startedAt: number): Promise<PracticeSession> {
    const now = nowSeconds();
    await this.driver.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO practice_sessions (id, user_id, primary_instrument_id, started_at, ended_at, duration_seconds, avg_confidence, source, status, edited, device, platform, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, 0, NULL, 'auto', 'active', 0, ?, ?, ?, ?)`,
        [id, this.userId, startedAt, startedAt, this.device.device, this.device.platform, now, now],
      );
      await this.logEventTx(tx, "session_started", id, {});
    });
    return (await this.getSession(id))!;
  }

  /**
   * Re-derives a session's segments and totals from its heartbeats. Sessions
   * a user edited keep their (authoritative) segments.
   */
  async rebuildSession(sessionId: string, timeoutSeconds: number): Promise<PracticeSession | null> {
    await this.driver.transaction((tx) => this.rebuildSessionTx(tx, sessionId, timeoutSeconds));
    return this.getSession(sessionId);
  }

  private async rebuildSessionTx(tx: SqlExecutor, sessionId: string, timeoutSeconds: number) {
    const rows = await tx.select<Row>(`SELECT * FROM practice_sessions WHERE id = ?`, [sessionId]);
    if (!rows[0]) return;
    const session = mapSession(rows[0]);
    if (session.edited) return;
    const hbs = await this.heartbeatsForSession(sessionId, tx);
    const summary = summarizeSession(sessionId, hbs, { timeoutSeconds });
    await tx.execute(`DELETE FROM session_segments WHERE session_id = ?`, [sessionId]);
    if (!summary) {
      const first = hbs[0]?.time ?? session.startedAt;
      const last = hbs[hbs.length - 1]?.time ?? first;
      await tx.execute(
        `UPDATE practice_sessions SET started_at = ?, ended_at = ?, duration_seconds = 0, avg_confidence = NULL, primary_instrument_id = NULL, updated_at = ? WHERE id = ?`,
        [first, Math.max(first, last), nowSeconds(), sessionId],
      );
      return;
    }
    await this.writeSegmentsTx(tx, summary.segments);
    await tx.execute(
      `UPDATE practice_sessions SET primary_instrument_id = ?, started_at = ?, ended_at = ?, duration_seconds = ?, avg_confidence = ?, source = ?, updated_at = ? WHERE id = ?`,
      [
        summary.primaryInstrumentId, summary.startedAt, summary.endedAt, summary.durationSeconds,
        summary.avgConfidence, summary.source, nowSeconds(), sessionId,
      ],
    );
  }

  private async writeSegmentsTx(tx: SqlExecutor, segments: SessionSegment[]) {
    for (const g of segments) {
      await tx.execute(
        `INSERT INTO session_segments (id, session_id, instrument_id, started_at, ended_at, duration_seconds, avg_confidence, heartbeat_count, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [g.id, g.sessionId, g.instrumentId, g.startedAt, g.endedAt, g.durationSeconds, g.avgConfidence, g.heartbeatCount, g.source],
      );
    }
  }

  /**
   * Closes a session. Empty sessions (no practised time) are removed so
   * coughs and door slams don't clutter history.
   */
  async finalizeSession(sessionId: string, timeoutSeconds: number): Promise<PracticeSession | null> {
    return this.driver.transaction(async (tx) => {
      await this.rebuildSessionTx(tx, sessionId, timeoutSeconds);
      const rows = await tx.select<Row>(`SELECT * FROM practice_sessions WHERE id = ?`, [sessionId]);
      if (!rows[0]) return null;
      const session = mapSession(rows[0]);
      if (session.durationSeconds <= 0 && !session.edited) {
        await tx.execute(`DELETE FROM practice_sessions WHERE id = ?`, [sessionId]);
        return null;
      }
      await tx.execute(`UPDATE practice_sessions SET status = 'completed', updated_at = ? WHERE id = ?`, [nowSeconds(), sessionId]);
      await this.logEventTx(tx, "session_ended", sessionId, { durationSeconds: session.durationSeconds });
      return { ...session, status: "completed" as const };
    });
  }

  async activeSessions(): Promise<PracticeSession[]> {
    const rows = await this.driver.select<Row>(
      // Only this device's: an active session downloaded from another device is
      // still being recorded there, and must not be closed or rebuilt here.
      `SELECT * FROM practice_sessions WHERE status = 'active' AND deleted_at IS NULL AND user_id = ? AND device = ? ORDER BY started_at`,
      [this.userId, this.device.device],
    );
    return rows.map(mapSession);
  }

  async getSession(id: string): Promise<SessionWithSegments | null> {
    const rows = await this.driver.select<Row>(`SELECT * FROM practice_sessions WHERE id = ?`, [id]);
    if (!rows[0]) return null;
    const segs = await this.driver.select<Row>(`SELECT * FROM session_segments WHERE session_id = ? ORDER BY started_at`, [id]);
    const notes = await this.driver.select<Row>(
      `SELECT * FROM practice_notes WHERE session_id = ? AND deleted_at IS NULL ORDER BY created_at`,
      [id],
    );
    return { ...mapSession(rows[0]), segments: segs.map(mapSegment), notes: notes.map(mapNote) };
  }

  async listSessions(q: SessionQuery = {}): Promise<SessionWithSegments[]> {
    const where = [`s.user_id = ?`, `s.deleted_at IS NULL`];
    const params: SqlValue[] = [this.userId];
    if (!q.includeActive) where.push(`s.status = 'completed'`);
    if (q.from != null) {
      where.push(`s.ended_at >= ?`);
      params.push(q.from);
    }
    if (q.to != null) {
      where.push(`s.started_at < ?`);
      params.push(q.to);
    }
    if (q.instrumentId !== undefined) {
      if (q.instrumentId === null) where.push(`EXISTS (SELECT 1 FROM session_segments g WHERE g.session_id = s.id AND g.instrument_id IS NULL)`);
      else {
        where.push(`EXISTS (SELECT 1 FROM session_segments g WHERE g.session_id = s.id AND g.instrument_id = ?)`);
        params.push(q.instrumentId);
      }
    }
    const limit = Math.min(Math.max(q.limit ?? 100, 1), 1000);
    const rows = await this.driver.select<Row>(
      `SELECT s.* FROM practice_sessions s WHERE ${where.join(" AND ")} ORDER BY s.started_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, q.offset ?? 0],
    );
    if (rows.length === 0) return [];
    const ids = rows.map((r) => String(r.id));
    const marks = ids.map(() => "?").join(",");
    const segs = await this.driver.select<Row>(
      `SELECT * FROM session_segments WHERE session_id IN (${marks}) ORDER BY started_at`,
      ids,
    );
    const notes = await this.driver.select<Row>(
      `SELECT * FROM practice_notes WHERE session_id IN (${marks}) AND deleted_at IS NULL ORDER BY created_at`,
      ids,
    );
    return rows.map((r) => {
      const id = String(r.id);
      return {
        ...mapSession(r),
        segments: segs.filter((g) => g.session_id === id).map(mapSegment),
        notes: notes.filter((x) => x.session_id === id).map(mapNote),
      };
    });
  }

  /** All segments of non-deleted sessions (active ones included) — the input to statistics. */
  async allSegments(from?: number): Promise<SessionSegment[]> {
    const rows = await this.driver.select<Row>(
      `SELECT g.* FROM session_segments g JOIN practice_sessions s ON s.id = g.session_id
       WHERE s.deleted_at IS NULL AND s.user_id = ? ${from != null ? "AND g.ended_at >= ?" : ""}
       ORDER BY g.started_at`,
      from != null ? [this.userId, from] : [this.userId],
    );
    return rows.map(mapSegment);
  }

  /**
   * Replaces a session's segments with user-edited ones. The session is
   * marked `edited`, so it will no longer be re-derived from heartbeats.
   */
  async updateSessionSegments(sessionId: string, edits: SegmentEdit[]): Promise<SessionWithSegments> {
    const session = await this.getSession(sessionId);
    assert(session && session.deletedAt == null, "Session not found");
    assert(session.status === "completed", "Stop tracking before editing the live session");
    assert(edits.length > 0, "A session needs at least one segment (delete the session instead)");
    const known = new Set((await this.listInstruments({ includeDeleted: true })).map((i) => i.id));
    const now = nowSeconds();
    const segments: SessionSegment[] = edits.map((e) => {
      assert(e.instrumentId === null || known.has(e.instrumentId), `Unknown instrument "${e.instrumentId}"`);
      assert(Number.isFinite(e.startedAt) && Number.isFinite(e.endedAt), "Invalid segment time");
      assert(e.endedAt > e.startedAt, "Segment end must be after its start");
      assert(e.endedAt <= now + 60, "Segments cannot end in the future");
      assert(e.durationSeconds > 0, "Segment duration must be positive");
      assert(e.durationSeconds <= e.endedAt - e.startedAt + 1e-6, "Practised time cannot exceed the segment's span");
      const prev = session.segments.find((g) => g.id === e.id);
      const changed =
        !prev ||
        prev.instrumentId !== e.instrumentId ||
        prev.startedAt !== e.startedAt ||
        prev.endedAt !== e.endedAt ||
        prev.durationSeconds !== e.durationSeconds;
      return {
        id: uuid(),
        sessionId,
        instrumentId: e.instrumentId,
        startedAt: e.startedAt,
        endedAt: e.endedAt,
        durationSeconds: e.durationSeconds,
        avgConfidence: changed ? null : prev.avgConfidence,
        heartbeatCount: prev?.heartbeatCount ?? 0,
        source: changed ? (prev ? "corrected" : "manual") : prev.source,
      };
    });
    const summary = summarizeSegments(segments);
    await this.driver.transaction(async (tx) => {
      await tx.execute(`DELETE FROM session_segments WHERE session_id = ?`, [sessionId]);
      await this.writeSegmentsTx(tx, segments);
      await tx.execute(
        `UPDATE practice_sessions SET primary_instrument_id = ?, started_at = ?, ended_at = ?, duration_seconds = ?, avg_confidence = ?, source = ?, edited = 1, updated_at = ? WHERE id = ?`,
        [
          summary.primaryInstrumentId, summary.startedAt, summary.endedAt, summary.durationSeconds,
          summary.avgConfidence, session.source === "manual" ? "manual" : "mixed", now, sessionId,
        ],
      );
      await this.logEventTx(tx, "session_edited", sessionId, { segments: segments.length });
    });
    return (await this.getSession(sessionId))!;
  }

  async addManualSession(input: ManualSessionInput): Promise<SessionWithSegments> {
    const inst = await this.getInstrument(input.instrumentId);
    assert(inst, `Unknown instrument "${input.instrumentId}"`);
    assert(Number.isFinite(input.startedAt) && input.startedAt > 1e9, "Invalid start time");
    assert(input.durationSeconds >= 60, "Manual sessions must be at least one minute");
    assert(input.durationSeconds <= 12 * 3600, "Manual sessions are limited to 12 hours");
    const endedAt = input.startedAt + input.durationSeconds;
    assert(endedAt <= nowSeconds() + 60, "Sessions cannot end in the future");
    const id = uuid();
    const now = nowSeconds();
    await this.driver.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO practice_sessions (id, user_id, primary_instrument_id, started_at, ended_at, duration_seconds, avg_confidence, source, status, edited, device, platform, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 'manual', 'completed', 1, ?, ?, ?, ?)`,
        [id, this.userId, input.instrumentId, input.startedAt, endedAt, input.durationSeconds, this.device.device, this.device.platform, now, now],
      );
      await this.writeSegmentsTx(tx, [
        {
          id: uuid(),
          sessionId: id,
          instrumentId: input.instrumentId,
          startedAt: input.startedAt,
          endedAt,
          durationSeconds: input.durationSeconds,
          avgConfidence: null,
          heartbeatCount: 0,
          source: "manual",
        },
      ]);
      if (input.note?.trim()) await this.addNoteTx(tx, id, input.note.trim());
      await this.logEventTx(tx, "manual_session_added", id, { durationSeconds: input.durationSeconds });
    });
    return (await this.getSession(id))!;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const r = await tx.execute(`UPDATE practice_sessions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`, [
        nowSeconds(),
        nowSeconds(),
        sessionId,
      ]);
      assert(r.changes === 1, "Session not found");
      await this.logEventTx(tx, "session_deleted", sessionId, {});
    });
  }

  async restoreSession(sessionId: string): Promise<void> {
    await this.driver.execute(`UPDATE practice_sessions SET deleted_at = NULL, updated_at = ? WHERE id = ?`, [nowSeconds(), sessionId]);
  }

  // -------------------------------------------------------------------- sync

  /**
   * The next batch of changes the account server hasn't seen: instruments and
   * sessions changed since their last upload, and heartbeats never uploaded
   * (or relabelled by a correction). Sessions referenced by the heartbeats are
   * always included so the server can attach them. Notes, goals and settings
   * stay on the device.
   */
  async syncBatch(limits: { heartbeats: number; sessions: number }): Promise<SyncRequest> {
    const instRows = await this.driver.select<Row>(`SELECT * FROM instruments WHERE synced_at IS NULL OR synced_at < updated_at`);
    const hbRows = await this.driver.select<Row>(
      `SELECT * FROM practice_heartbeats WHERE synced = 0 AND user_id = ? ORDER BY time, id LIMIT ?`,
      [this.userId, limits.heartbeats],
    );
    const sessionIds = new Set(hbRows.map((r) => String(r.session_id)));
    const dirty = await this.driver.select<Row>(
      `SELECT id FROM practice_sessions WHERE (synced_at IS NULL OR synced_at < updated_at) AND user_id = ? ORDER BY updated_at LIMIT ?`,
      [this.userId, limits.sessions],
    );
    for (const r of dirty) if (sessionIds.size < limits.sessions) sessionIds.add(String(r.id));
    const sessions: SyncSession[] = [];
    for (const id of sessionIds) {
      const rows = await this.driver.select<Row>(`SELECT * FROM practice_sessions WHERE id = ?`, [id]);
      if (!rows[0]) continue;
      const ss = mapSession(rows[0]);
      const segs = await this.driver.select<Row>(`SELECT * FROM session_segments WHERE session_id = ? ORDER BY started_at`, [id]);
      sessions.push({
        id: ss.id,
        primaryInstrumentId: ss.primaryInstrumentId,
        startedAt: ss.startedAt,
        endedAt: ss.endedAt,
        durationSeconds: ss.durationSeconds,
        avgConfidence: ss.avgConfidence,
        source: ss.source,
        status: ss.status,
        edited: ss.edited,
        device: ss.device.slice(0, 64),
        platform: ss.platform.slice(0, 64),
        createdAt: ss.createdAt,
        updatedAt: ss.updatedAt,
        deletedAt: ss.deletedAt,
        segments: segs.map(mapSegment).map((g) => ({
          id: g.id,
          instrumentId: g.instrumentId,
          startedAt: g.startedAt,
          endedAt: g.endedAt,
          durationSeconds: g.durationSeconds,
          source: g.source,
        })),
      });
    }
    const instruments: SyncInstrument[] = instRows.map(mapInstrument).map((i, k) => ({
      id: i.id,
      name: i.name,
      family: i.family,
      color: i.color,
      isBuiltin: i.isBuiltin,
      updatedAt: i.updatedAt,
      deletedAt: n(instRows[k].deleted_at),
    }));
    const heartbeats: SyncHeartbeat[] = hbRows.map(mapHeartbeat).map((h) => ({
      id: h.id,
      sessionId: h.sessionId,
      time: h.time,
      instrumentId: h.instrumentId,
      confidence: h.confidence,
      status: h.status,
      source: h.source,
      detector: h.detector,
      device: h.device.slice(0, 64),
      platform: h.platform.slice(0, 64),
      levelDb: h.levelDb,
      fieldsHash: h.fieldsHash,
    }));
    return { instruments, sessions, heartbeats };
  }

  /**
   * Records what the server accepted. Rows are marked with the version that
   * was sent, so anything that changed while the upload was in flight stays
   * pending for the next round.
   */
  async markSynced(batch: SyncRequest): Promise<void> {
    await this.driver.transaction(async (tx) => {
      for (const i of batch.instruments) await tx.execute(`UPDATE instruments SET synced_at = ? WHERE id = ? AND updated_at <= ?`, [i.updatedAt, i.id, i.updatedAt]);
      for (const ss of batch.sessions) await tx.execute(`UPDATE practice_sessions SET synced_at = ? WHERE id = ? AND updated_at <= ?`, [ss.updatedAt, ss.id, ss.updatedAt]);
      for (const h of batch.heartbeats) {
        await tx.execute(`UPDATE practice_heartbeats SET synced = 1 WHERE id = ? AND COALESCE(instrument_id, '') = ? AND source = ?`, [h.id, h.instrumentId ?? "", h.source]);
      }
    });
  }

  /**
   * Merges what the account server sent (GET /sync) into this database:
   * instruments and sessions last-writer-wins on updated_at, heartbeats
   * inserted once (by id / fields hash). Everything merged is marked as
   * synced, so it isn't uploaded back. Heartbeats older than the retention
   * window are skipped, as they would be pruned anyway.
   */
  async applyRemote(pull: Pick<SyncPullResponse, "instruments" | "sessions" | "heartbeats">): Promise<{ instruments: number; sessions: number; heartbeats: number }> {
    const settings = await this.getSettings();
    const cutoff = nowSeconds() - settings.heartbeatRetentionDays * 86400;
    const changed = { instruments: 0, sessions: 0, heartbeats: 0 };
    await this.driver.transaction(async (tx) => {
      const local = new Map((await tx.select<Row>(`SELECT id, updated_at FROM instruments`)).map((r) => [String(r.id), Number(r.updated_at)]));
      for (const i of pull.instruments) {
        const mine = local.get(i.id);
        if (mine === undefined) {
          await tx.execute(
            `INSERT INTO instruments (id, name, family, color, model_labels, enabled, min_confidence, is_builtin, created_at, updated_at, deleted_at, synced_at)
             VALUES (?, ?, ?, ?, '[]', 1, NULL, ?, ?, ?, ?, ?)`,
            [i.id, i.name, i.family, i.color, i.isBuiltin ? 1 : 0, i.updatedAt, i.updatedAt, i.deletedAt, i.updatedAt],
          );
        } else if (mine < i.updatedAt) {
          await tx.execute(
            `UPDATE instruments SET name = ?, family = ?, color = ?, updated_at = ?, deleted_at = ?, synced_at = ? WHERE id = ?`,
            [i.name, i.family, i.color, i.updatedAt, i.deletedAt, i.updatedAt, i.id],
          );
        } else continue;
        local.set(i.id, i.updatedAt);
        changed.instruments++;
      }
      // Instrument references must resolve locally (foreign keys); unknown ones become "unidentified".
      const inst = (id: string | null) => (id !== null && local.has(id) ? id : null);

      const sessions = new Set<string>();
      const touched = new Set<string>();
      for (const s of pull.sessions) {
        const rows = await tx.select<Row>(`SELECT updated_at FROM practice_sessions WHERE id = ?`, [s.id]);
        sessions.add(s.id);
        if (rows[0] && Number(rows[0].updated_at) >= s.updatedAt) continue;
        const cols = [
          inst(s.primaryInstrumentId), s.startedAt, s.endedAt, s.durationSeconds, s.avgConfidence, s.source, s.status,
          s.edited ? 1 : 0, s.device, s.platform, s.createdAt, s.updatedAt, s.deletedAt, s.updatedAt,
        ];
        if (rows[0]) {
          await tx.execute(
            `UPDATE practice_sessions SET primary_instrument_id = ?, started_at = ?, ended_at = ?, duration_seconds = ?, avg_confidence = ?,
               source = ?, status = ?, edited = ?, device = ?, platform = ?, created_at = ?, updated_at = ?, deleted_at = ?, synced_at = ?
             WHERE id = ?`,
            [...cols, s.id],
          );
        } else {
          await tx.execute(
            `INSERT INTO practice_sessions (primary_instrument_id, started_at, ended_at, duration_seconds, avg_confidence, source, status,
               edited, device, platform, created_at, updated_at, deleted_at, synced_at, id, user_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [...cols, s.id, this.userId],
          );
        }
        await tx.execute(`DELETE FROM session_segments WHERE session_id = ?`, [s.id]);
        for (const g of s.segments) {
          await tx.execute(
            `INSERT OR REPLACE INTO session_segments (id, session_id, instrument_id, started_at, ended_at, duration_seconds, avg_confidence, heartbeat_count, source)
             VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
            [g.id, s.id, inst(g.instrumentId), g.startedAt, g.endedAt, g.durationSeconds, g.source],
          );
        }
        touched.add(s.id);
        changed.sessions++;
      }

      for (const h of pull.heartbeats) {
        if (h.time < cutoff) continue;
        if (!sessions.has(h.sessionId)) {
          const exists = await tx.select<Row>(`SELECT 1 AS x FROM practice_sessions WHERE id = ?`, [h.sessionId]);
          if (!exists[0]) continue;
          sessions.add(h.sessionId);
        }
        const r = await tx.execute(
          `INSERT OR IGNORE INTO practice_heartbeats (id, user_id, session_id, time, instrument_id, confidence, status, source, detector, device, platform, level_db, segment_hint, fields_hash, created_at, synced)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1)`,
          [h.id, this.userId, h.sessionId, h.time, inst(h.instrumentId), h.confidence, h.status, h.source, h.detector, h.device, h.platform, h.levelDb, h.fieldsHash, h.time],
        );
        let n = r.changes;
        if (!n) {
          // Relabelled on another device; local, not-yet-uploaded corrections win.
          n = (
            await tx.execute(
              `UPDATE practice_heartbeats SET instrument_id = ?, source = ?
               WHERE fields_hash = ? AND synced = 1 AND (COALESCE(instrument_id, '') <> ? OR source <> ?)`,
              [inst(h.instrumentId), h.source, h.fieldsHash, inst(h.instrumentId) ?? "", h.source],
            )
          ).changes;
        }
        if (n) {
          touched.add(h.sessionId);
          changed.heartbeats++;
        }
      }
      for (const id of touched) {
        await tx.execute(
          `UPDATE session_segments SET heartbeat_count = (
             SELECT COUNT(*) FROM practice_heartbeats h
             WHERE h.session_id = session_segments.session_id AND h.status = 'playing'
               AND h.time >= session_segments.started_at AND h.time <= session_segments.ended_at
               AND COALESCE(h.instrument_id, '') = COALESCE(session_segments.instrument_id, ''))
           WHERE session_id = ?`,
          [id],
        );
      }
    });
    return changed;
  }

  async pendingSync(): Promise<{ sessions: number; heartbeats: number }> {
    const a = await this.driver.select<{ c: number }>(`SELECT COUNT(*) AS c FROM practice_sessions WHERE synced_at IS NULL OR synced_at < updated_at`);
    const b = await this.driver.select<{ c: number }>(`SELECT COUNT(*) AS c FROM practice_heartbeats WHERE synced = 0`);
    return { sessions: Number(a[0]?.c ?? 0), heartbeats: Number(b[0]?.c ?? 0) };
  }

  /** Signing in to a different account: everything must be uploaded again. */
  async markAllUnsynced(): Promise<void> {
    await this.driver.transaction(async (tx) => {
      await tx.execute(`UPDATE practice_heartbeats SET synced = 0`);
      await tx.execute(`UPDATE practice_sessions SET synced_at = NULL`);
      await tx.execute(`UPDATE instruments SET synced_at = NULL`);
    });
  }

  // ------------------------------------------------------------------- notes

  private async addNoteTx(tx: SqlExecutor, sessionId: string, body: string): Promise<string> {
    const id = uuid();
    const now = nowSeconds();
    await tx.execute(`INSERT INTO practice_notes (id, session_id, user_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`, [
      id,
      sessionId,
      this.userId,
      body,
      now,
      now,
    ]);
    return id;
  }

  async addNote(sessionId: string, body: string): Promise<void> {
    const text = body.trim();
    assert(text.length > 0 && text.length <= 10000, "Notes must be 1–10,000 characters");
    await this.driver.transaction((tx) => this.addNoteTx(tx, sessionId, text));
  }

  async updateNote(noteId: string, body: string): Promise<void> {
    const text = body.trim();
    assert(text.length > 0 && text.length <= 10000, "Notes must be 1–10,000 characters");
    await this.driver.execute(`UPDATE practice_notes SET body = ?, updated_at = ? WHERE id = ?`, [text, nowSeconds(), noteId]);
  }

  async deleteNote(noteId: string): Promise<void> {
    await this.driver.execute(`UPDATE practice_notes SET deleted_at = ?, updated_at = ? WHERE id = ?`, [nowSeconds(), nowSeconds(), noteId]);
  }

  // ------------------------------------------------------------------- goals

  async listGoals(): Promise<PracticeGoal[]> {
    const rows = await this.driver.select<Row>(
      `SELECT * FROM practice_goals WHERE user_id = ? AND deleted_at IS NULL ORDER BY CASE period WHEN 'day' THEN 0 WHEN 'week' THEN 1 ELSE 2 END, created_at`,
      [this.userId],
    );
    return rows.map(mapGoal);
  }

  async createGoal(input: { period: GoalPeriod; targetSeconds: number; instrumentId: string | null }): Promise<PracticeGoal> {
    const max = { day: 86400, week: 7 * 86400, month: 31 * 86400 }[input.period];
    assert(max, "Goal period must be day, week or month");
    assert(Number.isInteger(input.targetSeconds) && input.targetSeconds >= 60, "Goal target must be at least one minute");
    assert(input.targetSeconds <= max, `A ${input.period}ly goal cannot exceed the length of the period`);
    if (input.instrumentId) assert(await this.getInstrument(input.instrumentId), "Unknown instrument");
    const goals = await this.listGoals();
    assert(goals.length < MAX_GOALS, `You can have at most ${MAX_GOALS} goals`);
    assert(
      !goals.some((g) => g.period === input.period && g.instrumentId === input.instrumentId),
      "A goal for that period and instrument already exists",
    );
    const id = uuid();
    const now = nowSeconds();
    await this.driver.execute(
      `INSERT INTO practice_goals (id, user_id, period, target_seconds, instrument_id, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      [id, this.userId, input.period, input.targetSeconds, input.instrumentId, now, now],
    );
    return (await this.listGoals()).find((g) => g.id === id)!;
  }

  async updateGoal(id: string, patch: { targetSeconds?: number; active?: boolean }): Promise<void> {
    if (patch.targetSeconds != null) assert(Number.isInteger(patch.targetSeconds) && patch.targetSeconds >= 60, "Goal target must be at least one minute");
    const sets: string[] = [];
    const params: SqlValue[] = [];
    if (patch.targetSeconds != null) {
      sets.push("target_seconds = ?");
      params.push(patch.targetSeconds);
    }
    if (patch.active != null) {
      sets.push("active = ?");
      params.push(patch.active ? 1 : 0);
    }
    if (!sets.length) return;
    await this.driver.execute(`UPDATE practice_goals SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, [...params, nowSeconds(), id]);
  }

  async deleteGoal(id: string): Promise<void> {
    await this.driver.execute(`UPDATE practice_goals SET deleted_at = ?, updated_at = ? WHERE id = ?`, [nowSeconds(), nowSeconds(), id]);
  }

  // ------------------------------------------------------------------ events

  private async logEventTx(tx: SqlExecutor, type: PracticeEventType, sessionId: string | null, payload: Record<string, unknown>) {
    await tx.execute(`INSERT INTO practice_events (id, user_id, session_id, time, type, payload) VALUES (?, ?, ?, ?, ?, ?)`, [
      uuid(),
      this.userId,
      sessionId,
      nowSeconds(),
      type,
      JSON.stringify(payload),
    ]);
  }

  async logEvent(type: PracticeEventType, sessionId: string | null, payload: Record<string, unknown> = {}): Promise<void> {
    await this.driver.transaction((tx) => this.logEventTx(tx, type, sessionId, payload));
  }

  async recentEvents(limit = 50): Promise<PracticeEvent[]> {
    const rows = await this.driver.select<Row>(`SELECT * FROM practice_events WHERE user_id = ? ORDER BY time DESC LIMIT ?`, [
      this.userId,
      limit,
    ]);
    return rows.map(mapEvent);
  }

  // ------------------------------------------------------- export / backups

  static readonly EXPORT_TABLES = [
    "users",
    "instruments",
    "practice_sessions",
    "session_segments",
    "practice_heartbeats",
    "practice_events",
    "practice_goals",
    "practice_notes",
    "user_settings",
  ] as const;

  /** Portable JSON backup of every table (no audio is ever stored). */
  async exportJson(): Promise<JamTimeBackup> {
    const tables: Record<string, Row[]> = {};
    for (const t of Store.EXPORT_TABLES) tables[t] = await this.driver.select<Row>(`SELECT * FROM ${t}`);
    return { format: "jamtime-backup", version: 1, exportedAt: nowSeconds(), tables };
  }

  /**
   * Merges a JSON backup: rows are upserted by primary key, so importing the
   * same backup twice is harmless. Runs in one transaction — all or nothing.
   */
  async importJson(backup: JamTimeBackup): Promise<{ rows: number }> {
    assert(backup && backup.format === "jamtime-backup" && backup.version === 1, "Not a JamTime backup file");
    let count = 0;
    await this.driver.transaction(async (tx) => {
      for (const t of Store.EXPORT_TABLES) {
        const rows = backup.tables[t] ?? [];
        assert(Array.isArray(rows), `Corrupt backup: ${t}`);
        const cols = await tx.select<{ name: string }>(`PRAGMA table_info(${t})`);
        const allowed = new Set(cols.map((c) => String(c.name)));
        for (const row of rows) {
          const keys = Object.keys(row).filter((k) => allowed.has(k));
          if (!keys.length) continue;
          const verb = t === "practice_heartbeats" ? "INSERT OR IGNORE" : "INSERT OR REPLACE";
          await tx.execute(
            `${verb} INTO ${t} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
            keys.map((k) => row[k] as SqlValue),
          );
          count++;
        }
      }
    });
    return { rows: count };
  }

  /** Deletes all practice data (keeps instruments and settings). */
  async eraseAllData(): Promise<void> {
    await this.driver.transaction(async (tx) => {
      for (const t of ["practice_heartbeats", "session_segments", "practice_notes", "practice_events", "practice_sessions", "practice_goals"]) {
        await tx.execute(`DELETE FROM ${t}`);
      }
    });
  }

  async counts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const t of Store.EXPORT_TABLES) {
      const r = await this.driver.select<{ c: number }>(`SELECT COUNT(*) AS c FROM ${t}`);
      out[t] = Number(r[0]?.c ?? 0);
    }
    return out;
  }
}

export interface JamTimeBackup {
  format: "jamtime-backup";
  version: 1;
  exportedAt: number;
  tables: Record<string, Row[]>;
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "instrument";
}
