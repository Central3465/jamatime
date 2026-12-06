import type { SqlDriver } from "./driver";

/**
 * Ordered, append-only schema migrations. Never edit a migration that has
 * shipped; add a new one. Every table carries `updated_at` and a nullable
 * `deleted_at` tombstone (where rows can be deleted) so a future sync
 * service can merge changes between devices with last-writer-wins.
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  created_at    REAL NOT NULL,
  updated_at    REAL NOT NULL
);

CREATE TABLE instruments (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  family          TEXT NOT NULL CHECK (family IN ('keyboard','woodwind','brass','strings','percussion','other')),
  color           TEXT NOT NULL,
  model_labels    TEXT NOT NULL DEFAULT '[]',   -- JSON array of YAMNet labels
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  min_confidence  REAL CHECK (min_confidence IS NULL OR (min_confidence >= 0 AND min_confidence <= 1)),
  is_builtin      INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0,1)),
  created_at      REAL NOT NULL,
  updated_at      REAL NOT NULL,
  deleted_at      REAL
);

CREATE TABLE practice_sessions (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  primary_instrument_id  TEXT REFERENCES instruments(id) ON DELETE SET NULL,
  started_at             REAL NOT NULL,
  ended_at               REAL NOT NULL,
  duration_seconds       REAL NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  avg_confidence         REAL CHECK (avg_confidence IS NULL OR (avg_confidence >= 0 AND avg_confidence <= 1)),
  source                 TEXT NOT NULL CHECK (source IN ('auto','manual','mixed')),
  status                 TEXT NOT NULL CHECK (status IN ('active','completed')),
  edited                 INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0,1)),
  device                 TEXT NOT NULL DEFAULT '',
  platform               TEXT NOT NULL DEFAULT '',
  created_at             REAL NOT NULL,
  updated_at             REAL NOT NULL,
  deleted_at             REAL,
  CHECK (ended_at >= started_at)
);
CREATE INDEX idx_sessions_user_started ON practice_sessions(user_id, started_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_sessions_status ON practice_sessions(status) WHERE deleted_at IS NULL;

CREATE TABLE session_segments (
  id                TEXT PRIMARY KEY,
  session_id        TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
  instrument_id     TEXT REFERENCES instruments(id) ON DELETE SET NULL,
  started_at        REAL NOT NULL,
  ended_at          REAL NOT NULL,
  duration_seconds  REAL NOT NULL CHECK (duration_seconds >= 0),
  avg_confidence    REAL,
  heartbeat_count   INTEGER NOT NULL DEFAULT 0,
  source            TEXT NOT NULL CHECK (source IN ('auto','manual','corrected','import')),
  CHECK (ended_at >= started_at)
);
CREATE INDEX idx_segments_session ON session_segments(session_id, started_at);
CREATE INDEX idx_segments_instrument_started ON session_segments(instrument_id, started_at);

CREATE TABLE practice_heartbeats (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id     TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
  time           REAL NOT NULL CHECK (time > 0),
  instrument_id  TEXT REFERENCES instruments(id) ON DELETE SET NULL,
  confidence     REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  status         TEXT NOT NULL CHECK (status IN ('playing','paused')),
  source         TEXT NOT NULL CHECK (source IN ('auto','manual','corrected','import')),
  detector       TEXT NOT NULL,
  device         TEXT NOT NULL DEFAULT '',
  platform       TEXT NOT NULL DEFAULT '',
  level_db       REAL,
  segment_hint   INTEGER NOT NULL DEFAULT 0,
  fields_hash    TEXT NOT NULL,
  created_at     REAL NOT NULL
);
-- Same role as Hackatime's unique fields_hash index: duplicates are rejected by the database.
CREATE UNIQUE INDEX idx_heartbeats_fields_hash ON practice_heartbeats(fields_hash);
CREATE INDEX idx_heartbeats_session_time ON practice_heartbeats(session_id, time);
CREATE INDEX idx_heartbeats_user_time ON practice_heartbeats(user_id, time);

CREATE TABLE practice_events (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id  TEXT REFERENCES practice_sessions(id) ON DELETE SET NULL,
  time        REAL NOT NULL,
  type        TEXT NOT NULL,
  payload     TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_events_user_time ON practice_events(user_id, time);
CREATE INDEX idx_events_session ON practice_events(session_id);

CREATE TABLE practice_goals (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period          TEXT NOT NULL CHECK (period IN ('day','week','month')),
  target_seconds  INTEGER NOT NULL CHECK (target_seconds > 0),
  instrument_id   TEXT REFERENCES instruments(id) ON DELETE CASCADE,
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at      REAL NOT NULL,
  updated_at      REAL NOT NULL,
  deleted_at      REAL
);
CREATE INDEX idx_goals_user ON practice_goals(user_id) WHERE deleted_at IS NULL;

CREATE TABLE practice_notes (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT NOT NULL CHECK (length(body) <= 10000),
  created_at  REAL NOT NULL,
  updated_at  REAL NOT NULL,
  deleted_at  REAL
);
CREATE INDEX idx_notes_session ON practice_notes(session_id) WHERE deleted_at IS NULL;

CREATE TABLE user_settings (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,      -- JSON
  updated_at  REAL NOT NULL,
  PRIMARY KEY (user_id, key)
);
`,
  },
  {
    version: 2,
    name: "sync_tracking",
    // Account sync (see account/sync.ts): which rows the server already has.
    sql: `
ALTER TABLE practice_heartbeats ADD COLUMN synced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE practice_sessions ADD COLUMN synced_at REAL;
ALTER TABLE instruments ADD COLUMN synced_at REAL;
CREATE INDEX idx_heartbeats_unsynced ON practice_heartbeats(time) WHERE synced = 0;
CREATE INDEX idx_sessions_unsynced ON practice_sessions(updated_at) WHERE synced_at IS NULL OR synced_at < updated_at;
`,
  },
];

export async function migrate(driver: SqlDriver): Promise<number[]> {
  await driver.execute(
    `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at REAL NOT NULL)`,
  );
  const rows = await driver.select<{ version: number }>(`SELECT version FROM schema_migrations`);
  const applied = new Set(rows.map((r) => Number(r.version)));
  const ran: number[] = [];
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    await driver.transaction(async (tx) => {
      for (const stmt of splitStatements(m.sql)) await tx.execute(stmt);
      await tx.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`, [
        m.version,
        m.name,
        Date.now() / 1000,
      ]);
    });
    ran.push(m.version);
  }
  return ran;
}

/** Splits a migration into statements (no semicolons inside our SQL literals). */
export function splitStatements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.replace(/--[^\n]*$/gm, "").trim())
    .filter(Boolean);
}
