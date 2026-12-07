import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * JamTime's shared (server) database: one SQLite file holding every account,
 * the heartbeats and session summaries their devices sync, and the admin
 * audit trail. Uses Node's built-in `node:sqlite`, so there is no native
 * module to compile and nothing to run besides this process.
 *
 * Design mirrors Hackatime: heartbeats are the source of truth for
 * leaderboard time; sessions/segments are what the user's own app shows
 * (including manual and edited practice).
 */
export type Db = DatabaseSync;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "accounts_and_sync",
    sql: `
CREATE TABLE users (
  id                   TEXT PRIMARY KEY,
  username             TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(username) BETWEEN 3 AND 24),
  display_name         TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 60),
  bio                  TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 280),
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  timezone             TEXT NOT NULL DEFAULT 'UTC',
  is_public            INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0,1)),
  show_on_leaderboard  INTEGER NOT NULL DEFAULT 1 CHECK (show_on_leaderboard IN (0,1)),
  -- Moderation (Hackatime's trust levels, reduced to the two that matter):
  leaderboard_hidden   INTEGER NOT NULL DEFAULT 0 CHECK (leaderboard_hidden IN (0,1)),
  banned_at            REAL,
  ban_reason           TEXT,
  banned_by            TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at           REAL NOT NULL,
  updated_at           REAL NOT NULL,
  last_seen_at         REAL,
  last_sync_at         REAL
);
CREATE INDEX idx_users_banned ON users(banned_at);

CREATE TABLE auth_tokens (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  label         TEXT NOT NULL DEFAULT '',
  created_at    REAL NOT NULL,
  last_used_at  REAL NOT NULL,
  expires_at    REAL NOT NULL
);
CREATE INDEX idx_tokens_user ON auth_tokens(user_id);

CREATE TABLE instruments (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          TEXT NOT NULL,
  name        TEXT NOT NULL,
  family      TEXT NOT NULL,
  color       TEXT NOT NULL,
  is_builtin  INTEGER NOT NULL DEFAULT 0,
  updated_at  REAL NOT NULL,
  deleted_at  REAL,
  PRIMARY KEY (user_id, id)
);

CREATE TABLE sessions (
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                     TEXT NOT NULL,
  primary_instrument_id  TEXT,
  started_at             REAL NOT NULL,
  ended_at               REAL NOT NULL,
  duration_seconds       REAL NOT NULL CHECK (duration_seconds >= 0),
  avg_confidence         REAL,
  source                 TEXT NOT NULL CHECK (source IN ('auto','manual','mixed')),
  status                 TEXT NOT NULL CHECK (status IN ('active','completed')),
  edited                 INTEGER NOT NULL DEFAULT 0,
  device                 TEXT NOT NULL DEFAULT '',
  platform               TEXT NOT NULL DEFAULT '',
  created_at             REAL NOT NULL,
  updated_at             REAL NOT NULL,
  deleted_at             REAL,
  -- Set by an admin: the session's heartbeats stop counting toward verified time.
  voided_at              REAL,
  voided_by              TEXT,
  received_at            REAL NOT NULL,
  PRIMARY KEY (user_id, id),
  CHECK (ended_at >= started_at)
);
CREATE INDEX idx_sessions_user_started ON sessions(user_id, started_at);

CREATE TABLE segments (
  user_id           TEXT NOT NULL,
  session_id        TEXT NOT NULL,
  id                TEXT NOT NULL,
  instrument_id     TEXT,
  started_at        REAL NOT NULL,
  ended_at          REAL NOT NULL,
  duration_seconds  REAL NOT NULL CHECK (duration_seconds >= 0),
  source            TEXT NOT NULL,
  PRIMARY KEY (user_id, session_id, id),
  FOREIGN KEY (user_id, session_id) REFERENCES sessions(user_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_segments_user_started ON segments(user_id, started_at);

CREATE TABLE heartbeats (
  rowid_         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT NOT NULL,
  client_id      TEXT NOT NULL,
  session_id     TEXT NOT NULL,
  time           REAL NOT NULL,
  instrument_id  TEXT,
  confidence     REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  status         TEXT NOT NULL CHECK (status IN ('playing','paused')),
  source         TEXT NOT NULL CHECK (source IN ('auto','manual','corrected','import')),
  detector       TEXT NOT NULL,
  device         TEXT NOT NULL DEFAULT '',
  platform       TEXT NOT NULL DEFAULT '',
  level_db       REAL,
  fields_hash    TEXT NOT NULL,
  received_at    REAL NOT NULL,
  -- Seconds this heartbeat adds to the user's verified practice time (see verify.ts).
  verified_seconds REAL NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id, session_id) REFERENCES sessions(user_id, id) ON DELETE CASCADE
);
-- Hackatime's fields_hash uniqueness, scoped per account.
CREATE UNIQUE INDEX idx_heartbeats_user_hash ON heartbeats(user_id, fields_hash);
CREATE INDEX idx_heartbeats_user_time ON heartbeats(user_id, time);
CREATE INDEX idx_heartbeats_session ON heartbeats(user_id, session_id);
CREATE INDEX idx_heartbeats_time ON heartbeats(time) WHERE verified_seconds > 0;

CREATE TABLE admin_actions (
  id              TEXT PRIMARY KEY,
  admin_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  admin_username  TEXT NOT NULL,
  target_user_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_username TEXT,
  action          TEXT NOT NULL,
  reason          TEXT NOT NULL DEFAULT '',
  payload         TEXT NOT NULL DEFAULT '{}',
  created_at      REAL NOT NULL
);
CREATE INDEX idx_admin_actions_created ON admin_actions(created_at);
`,
  },
  {
    version: 2,
    name: "pull_sync",
    // Change sequence numbers so devices can download what changed since
    // their last pull (GET /api/v1/sync). Every write of a session or a
    // heartbeat takes a fresh number from sync_counter.
    sql: `
CREATE TABLE sync_counter (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL);
INSERT INTO sync_counter (id, seq) VALUES (1, 1);
ALTER TABLE sessions ADD COLUMN seq INTEGER NOT NULL DEFAULT 1;
ALTER TABLE heartbeats ADD COLUMN seq INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_sessions_user_seq ON sessions(user_id, seq);
CREATE INDEX idx_heartbeats_user_seq ON heartbeats(user_id, seq);
`,
  },
];

/**
 * Reserves `count` consecutive change numbers and returns a function handing
 * them out in order. Call inside the write transaction.
 */
export function seqBlock(db: Db, count: number): () => number {
  const r = db.prepare(`UPDATE sync_counter SET seq = seq + ? WHERE id = 1 RETURNING seq`).get(Math.max(1, count)) as { seq: number };
  let next = Number(r.seq) - Math.max(1, count) + 1;
  const last = Number(r.seq);
  return () => {
    if (next > last) throw new Error("seqBlock exhausted");
    return next++;
  };
}

/**
 * Where the SQLite file lives. DATABASE_URL wins (Railway, Heroku-style
 * hosting), then JAMTIME_DB, then data/jamtime.sqlite. Accepted forms:
 *
 *   DATABASE_URL=file:/data/jamtime.sqlite      (absolute)
 *   DATABASE_URL=file:./data/jamtime.sqlite     (relative to the working dir)
 *   DATABASE_URL=sqlite:///data/jamtime.sqlite  (absolute)
 *   DATABASE_URL=/data/jamtime.sqlite           (plain path)
 *   DATABASE_URL=:memory:                       (throwaway, for tests)
 */
export function databasePath(env: Record<string, string | undefined>): string {
  const raw = (env.DATABASE_URL ?? "").trim();
  if (!raw) return resolve(env.JAMTIME_DB ?? "data/jamtime.sqlite");
  if (raw === ":memory:") return raw;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase();
  if (scheme && scheme !== "file" && scheme !== "sqlite" && scheme !== "sqlite3" && !/^[a-z]$/i.test(scheme)) {
    throw new Error(
      `DATABASE_URL uses "${scheme}:", but JamTime stores its data in SQLite. ` +
        `Set DATABASE_URL to a SQLite file such as file:/data/jamtime.sqlite (on Railway, a path on a mounted volume).`,
    );
  }
  let path = raw;
  if (scheme && scheme.length > 1) {
    path = raw.slice(scheme.length + 1);
    // file://host/path and sqlite:///path: drop the authority part ("//" or "//localhost").
    if (path.startsWith("//")) path = path.slice(2).replace(/^localhost(?=\/)/i, "");
    path = path.replace(/[?#].*$/, "");
    path = decodeURIComponent(path);
  }
  if (!path) throw new Error("DATABASE_URL has no file path");
  return path === ":memory:" ? path : resolve(path);
}

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
  migrate(db);
  return db;
}

export function migrate(db: Db): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at REAL NOT NULL)`);
  const applied = new Set((db.prepare(`SELECT version FROM schema_migrations`).all() as { version: number }[]).map((r) => r.version));
  const ran: number[] = [];
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    tx(db, () => {
      db.exec(m.sql);
      db.prepare(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`).run(m.version, m.name, Date.now() / 1000);
    });
    ran.push(m.version);
  }
  return ran;
}

/** Runs `fn` in a write transaction (BEGIN IMMEDIATE avoids upgrade deadlocks). */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export type Row = Record<string, unknown>;
