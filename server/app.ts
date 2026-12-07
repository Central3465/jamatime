import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import {
  API_PREFIX,
  PASSWORD_MAX,
  PASSWORD_MIN,
  SYNC_LIMITS,
  USERNAME_RE,
  type AdminAuditEntry,
  type AdminHeartbeat,
  type AdminHeartbeatPage,
  type AdminOverview,
  type AdminSessionRow,
  type AdminUserDetail,
  type AdminUserRow,
  type AuthResponse,
  type HeartbeatPage,
  type HourBucket,
  type Leaderboard,
  type LeaderboardEntry,
  type LeaderboardPeriod,
  type Me,
  type Profile,
  type PublicUser,
  type SessionPage,
  type SyncHeartbeat,
  type SyncInstrument,
  type SyncPullResponse,
  type SyncSession,
  type SyncRejection,
  type SyncResponse,
  type TokenInfo,
} from "../src/core/api";
import { BUILTIN_INSTRUMENTS, UNKNOWN_INSTRUMENT_COLOR } from "../src/core/instruments";
import { uuid } from "../src/core/ids";
import { dummyPasswordHash, hashPassword, hashToken, newToken, RateLimiter, verifyPassword } from "./auth";
import { seqBlock, tx, type Db, type Row } from "./db";
import { fraudSignals } from "./fraud";
import { cleanText, HttpError, isValidTimezone, validateHeartbeat, validateInstrument, validateSession } from "./validate";
import { recomputeAll, recomputeSession, recomputeVerified } from "./verify";

export interface ServerConfig {
  db: Db;
  /** Usernames that are made admins when they register (and at startup, see index.ts). */
  admins?: string[];
  /** Allow new sign-ups (default true). */
  registrationOpen?: boolean;
  /** Allowed CORS origins for the API; default "*" (safe: auth is a bearer token, never a cookie). */
  corsOrigins?: string[] | "*";
  /** Token lifetime in days, renewed on use (default 90). */
  tokenDays?: number;
  now?: () => number;
}

type Vars = { user: Row | null; tokenId: string | null };
type C = Context<{ Variables: Vars }>;

const json = <T>(c: C, body: T, status = 200) => c.json(body as never, status as 200);

function toPublic(u: Row): PublicUser {
  return {
    id: String(u.id),
    username: String(u.username),
    displayName: String(u.display_name),
    bio: String(u.bio ?? ""),
    role: u.role === "admin" ? "admin" : "user",
    createdAt: Number(u.created_at),
  };
}

function toMe(u: Row): Me {
  return {
    ...toPublic(u),
    timezone: String(u.timezone),
    isPublic: Number(u.is_public) === 1,
    showOnLeaderboard: Number(u.show_on_leaderboard) === 1,
    lastSyncAt: u.last_sync_at == null ? null : Number(u.last_sync_at),
  };
}

function toSyncInstrument(r: Row): SyncInstrument {
  return {
    id: String(r.id),
    name: String(r.name),
    family: String(r.family) as SyncInstrument["family"],
    color: String(r.color),
    isBuiltin: Number(r.is_builtin) === 1,
    updatedAt: Number(r.updated_at),
    deletedAt: r.deleted_at == null ? null : Number(r.deleted_at),
  };
}

function toSyncSession(r: Row, segs: Row[]): SyncSession {
  return {
    id: String(r.id),
    primaryInstrumentId: r.primary_instrument_id == null ? null : String(r.primary_instrument_id),
    startedAt: Number(r.started_at),
    endedAt: Number(r.ended_at),
    durationSeconds: Number(r.duration_seconds),
    avgConfidence: r.avg_confidence == null ? null : Number(r.avg_confidence),
    source: String(r.source) as SyncSession["source"],
    status: String(r.status) as SyncSession["status"],
    edited: Number(r.edited) === 1,
    device: String(r.device),
    platform: String(r.platform),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    deletedAt: r.deleted_at == null ? null : Number(r.deleted_at),
    segments: segs.map((g) => ({
      id: String(g.id),
      instrumentId: g.instrument_id == null ? null : String(g.instrument_id),
      startedAt: Number(g.started_at),
      endedAt: Number(g.ended_at),
      durationSeconds: Number(g.duration_seconds),
      source: String(g.source) as SyncSession["segments"][number]["source"],
    })),
  };
}

function toSyncHeartbeat(r: Row): SyncHeartbeat {
  return {
    id: String(r.client_id),
    sessionId: String(r.session_id),
    time: Number(r.time),
    instrumentId: r.instrument_id == null ? null : String(r.instrument_id),
    confidence: Number(r.confidence),
    status: String(r.status) as SyncHeartbeat["status"],
    source: String(r.source) as SyncHeartbeat["source"],
    detector: String(r.detector),
    device: String(r.device),
    platform: String(r.platform),
    levelDb: r.level_db == null ? null : Number(r.level_db),
    fieldsHash: String(r.fields_hash),
  };
}

/** Integer query parameter within [min, max]; `fallback` when absent. */
function intParam(v: string | undefined, fallback: number, min: number, max: number): number {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, "Expected a number");
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function numParam(v: string | undefined): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, "Expected a number");
  return n;
}

const PERIOD_SECONDS: Record<LeaderboardPeriod, number | null> = { "7d": 7 * 86400, "30d": 30 * 86400, all: null };

export function createApp(config: ServerConfig) {
  const { db } = config;
  const now = config.now ?? (() => Date.now() / 1000);
  const admins = new Set((config.admins ?? []).map((a) => a.toLowerCase()));
  const tokenTtl = (config.tokenDays ?? 90) * 86400;
  const limiter = new RateLimiter(() => now() * 1000);
  const lbCache = new Map<string, { at: number; rows: { user_id: string; secs: number }[] }>();

  const app = new Hono<{ Variables: Vars }>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code }, err.status as 400);
    if (err instanceof SyntaxError) return c.json({ error: "Malformed JSON body" }, 400);
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });

  app.use(`${API_PREFIX}/*`, secureHeaders({ crossOriginResourcePolicy: false }));
  app.use(
    `${API_PREFIX}/*`,
    cors({
      origin: config.corsOrigins && config.corsOrigins !== "*" ? config.corsOrigins : "*",
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      maxAge: 600,
    }),
  );
  app.use(`${API_PREFIX}/*`, bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: "Request body too large" }, 413) }));

  // ------------------------------------------------------------- helpers

  const ip = (c: C) => c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";

  const limit = (key: string, max: number, windowSeconds: number) => {
    const wait = limiter.take(key, max, windowSeconds * 1000);
    if (wait > 0) throw new HttpError(429, `Too many requests — try again in ${wait}s`, "rate_limited");
  };

  const body = async <T = Record<string, unknown>>(c: C): Promise<T> => {
    const b = await c.req.json().catch(() => {
      throw new HttpError(400, "Expected a JSON body");
    });
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "Expected a JSON object");
    return b as T;
  };

  const issueToken = (userId: string, label: string) => {
    const { token, hash } = newToken();
    const t = now();
    db.prepare(`INSERT INTO auth_tokens (id, user_id, token_hash, label, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      uuid(),
      userId,
      hash,
      label.slice(0, 80),
      t,
      t,
      t + tokenTtl,
    );
    return token;
  };

  const userById = (id: string) => db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as Row | undefined;

  const bannedError = (u: Row) =>
    new HttpError(403, `This account has been banned${u.ban_reason ? `: ${u.ban_reason}` : "."}`, "banned");

  /** Resolves the bearer token (if any). Banned accounts are refused outright. */
  const resolveAuth = (c: C, required: boolean): Row | null => {
    const h = c.req.header("authorization");
    const token = h?.startsWith("Bearer ") ? h.slice(7).trim() : null;
    if (!token) {
      if (required) throw new HttpError(401, "Sign in required", "unauthenticated");
      return null;
    }
    const row = db
      .prepare(
        `SELECT t.id AS token_id, t.last_used_at AS token_used, t.expires_at, u.* FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`,
      )
      .get(hashToken(token)) as Row | undefined;
    const t = now();
    if (!row || Number(row.expires_at) < t) {
      if (required) throw new HttpError(401, "Your session has expired — sign in again", "unauthenticated");
      return null;
    }
    if (row.banned_at != null) {
      if (required) throw bannedError(row);
      return null;
    }
    // Sliding expiry; write at most once a minute per token.
    if (t - Number(row.token_used) > 60) {
      db.prepare(`UPDATE auth_tokens SET last_used_at = ?, expires_at = ? WHERE id = ?`).run(t, t + tokenTtl, String(row.token_id));
      db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).run(t, String(row.id));
    }
    c.set("tokenId", String(row.token_id));
    return row;
  };

  const auth: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
    c.set("user", resolveAuth(c, true));
    await next();
  };
  const optionalAuth: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
    c.set("user", resolveAuth(c, false));
    await next();
  };
  const adminOnly: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
    const u = resolveAuth(c, true)!;
    if (u.role !== "admin") throw new HttpError(403, "Admins only", "forbidden");
    c.set("user", u);
    await next();
  };

  const me = (c: C) => c.get("user")!;

  const audit = (admin: Row, target: Row | null, action: string, reason = "", payload: Record<string, unknown> = {}) => {
    db.prepare(
      `INSERT INTO admin_actions (id, admin_id, admin_username, target_user_id, target_username, action, reason, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(uuid(), String(admin.id), String(admin.username), target ? String(target.id) : null, target ? String(target.username) : null, action, reason, JSON.stringify(payload), now());
  };

  /** Instrument display info for a user (their synced catalogue, falling back to built-ins). */
  const instrumentInfo = (userId: string) => {
    const rows = db.prepare(`SELECT id, name, color FROM instruments WHERE user_id = ?`).all(userId) as Row[];
    const map = new Map<string, { id: string; name: string; color: string }>();
    for (const b of BUILTIN_INSTRUMENTS) map.set(b.id, { id: b.id, name: b.name, color: b.color });
    for (const r of rows) map.set(String(r.id), { id: String(r.id), name: String(r.name), color: String(r.color) });
    return (id: string | null) =>
      id === null ? { id: null, name: "Unidentified", color: UNKNOWN_INSTRUMENT_COLOR } : (map.get(id) ?? { id, name: id, color: UNKNOWN_INSTRUMENT_COLOR });
  };

  // ---------------------------------------------------------------- auth

  const api = new Hono<{ Variables: Vars }>();

  api.get("/health", (c) => c.json({ ok: true, time: now() }));

  api.get("/config", (c) => c.json({ registrationOpen: config.registrationOpen !== false }));

  api.post("/auth/register", async (c) => {
    if (config.registrationOpen === false) throw new HttpError(403, "Registration is closed on this server", "registration_closed");
    limit(`register:${ip(c)}`, 10, 3600);
    const b = await body(c);
    const username = typeof b.username === "string" ? b.username.trim() : "";
    const password = typeof b.password === "string" ? b.password : "";
    if (!USERNAME_RE.test(username)) throw new HttpError(400, "Usernames are 3–24 letters, numbers, _ or -", "bad_username");
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) throw new HttpError(400, `Passwords need at least ${PASSWORD_MIN} characters`, "bad_password");
    if (password.toLowerCase() === username.toLowerCase()) throw new HttpError(400, "Your password can't be your username", "bad_password");
    const displayName = b.displayName === undefined || b.displayName === "" ? username : cleanText(b.displayName, 60);
    if (!displayName) throw new HttpError(400, "Display names are 1–60 characters", "bad_display_name");
    const timezone = isValidTimezone(b.timezone) ? b.timezone : "UTC";
    const hash = await hashPassword(password);
    const t = now();
    const id = uuid();
    try {
      db.prepare(
        `INSERT INTO users (id, username, display_name, password_hash, role, timezone, created_at, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, username, displayName, hash, admins.has(username.toLowerCase()) ? "admin" : "user", timezone, t, t, t);
    } catch (e) {
      if (String(e).includes("UNIQUE")) throw new HttpError(409, "That username is taken", "username_taken");
      throw e;
    }
    const token = issueToken(id, typeof b.label === "string" ? b.label : (c.req.header("user-agent") ?? ""));
    return json<AuthResponse>(c, { token, user: toMe(userById(id)!) }, 201);
  });

  api.post("/auth/login", async (c) => {
    const b = await body(c);
    const username = typeof b.username === "string" ? b.username.trim() : "";
    const password = typeof b.password === "string" ? b.password : "";
    limit(`login-ip:${ip(c)}`, 30, 900);
    limit(`login-user:${username.toLowerCase()}`, 10, 900);
    const u = db.prepare(`SELECT * FROM users WHERE username = ?`).get(username) as Row | undefined;
    const ok = await verifyPassword(password, u ? String(u.password_hash) : await dummyPasswordHash());
    if (!u || !ok) throw new HttpError(401, "Wrong username or password", "bad_credentials");
    if (u.banned_at != null) throw bannedError(u);
    limiter.reset(`login-user:${username.toLowerCase()}`);
    db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).run(now(), String(u.id));
    const token = issueToken(String(u.id), typeof b.label === "string" ? b.label : (c.req.header("user-agent") ?? ""));
    return json<AuthResponse>(c, { token, user: toMe(u) });
  });

  api.post("/auth/logout", auth, (c) => {
    db.prepare(`DELETE FROM auth_tokens WHERE id = ?`).run(c.get("tokenId")!);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ me

  api.get("/me", auth, (c) => json<Me>(c, toMe(me(c))));

  api.patch("/me", auth, async (c) => {
    const u = me(c);
    const b = await body(c);
    const sets: string[] = [];
    const vals: (string | number)[] = [];
    if (b.displayName !== undefined) {
      const v = cleanText(b.displayName, 60);
      if (!v) throw new HttpError(400, "Display names are 1–60 characters");
      sets.push("display_name = ?");
      vals.push(v);
    }
    if (b.bio !== undefined) {
      if (typeof b.bio !== "string" || b.bio.length > 280) throw new HttpError(400, "Bios are at most 280 characters");
      sets.push("bio = ?");
      vals.push(b.bio.trim());
    }
    if (b.timezone !== undefined) {
      if (!isValidTimezone(b.timezone)) throw new HttpError(400, "Unknown time zone");
      sets.push("timezone = ?");
      vals.push(b.timezone);
    }
    for (const [k, col] of [
      ["isPublic", "is_public"],
      ["showOnLeaderboard", "show_on_leaderboard"],
    ] as const) {
      if (b[k] !== undefined) {
        if (typeof b[k] !== "boolean") throw new HttpError(400, `${k} must be true or false`);
        sets.push(`${col} = ?`);
        vals.push(b[k] ? 1 : 0);
      }
    }
    if (sets.length) {
      db.prepare(`UPDATE users SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...vals, now(), String(u.id));
      lbCache.clear();
    }
    return json<Me>(c, toMe(userById(String(u.id))!));
  });

  api.post("/me/password", auth, async (c) => {
    const u = me(c);
    const b = await body(c);
    limit(`password:${u.id}`, 10, 900);
    if (typeof b.currentPassword !== "string" || !(await verifyPassword(b.currentPassword, String(u.password_hash))))
      throw new HttpError(400, "Your current password is wrong", "bad_credentials");
    if (typeof b.newPassword !== "string" || b.newPassword.length < PASSWORD_MIN || b.newPassword.length > PASSWORD_MAX)
      throw new HttpError(400, `Passwords need at least ${PASSWORD_MIN} characters`, "bad_password");
    const hash = await hashPassword(b.newPassword);
    tx(db, () => {
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(hash, now(), String(u.id));
      // Sign out every other device.
      db.prepare(`DELETE FROM auth_tokens WHERE user_id = ? AND id <> ?`).run(String(u.id), c.get("tokenId")!);
    });
    return c.json({ ok: true });
  });

  api.get("/me/tokens", auth, (c) => {
    const rows = db.prepare(`SELECT * FROM auth_tokens WHERE user_id = ? ORDER BY last_used_at DESC`).all(String(me(c).id)) as Row[];
    return json<TokenInfo[]>(
      c,
      rows.map((r) => ({
        id: String(r.id),
        label: String(r.label),
        createdAt: Number(r.created_at),
        lastUsedAt: Number(r.last_used_at),
        current: r.id === c.get("tokenId"),
      })),
    );
  });

  api.delete("/me/tokens/:id", auth, (c) => {
    db.prepare(`DELETE FROM auth_tokens WHERE id = ? AND user_id = ?`).run(c.req.param("id"), String(me(c).id));
    return c.json({ ok: true });
  });

  /** Deletes the account and everything synced to it (local data on devices is untouched). */
  api.delete("/me", auth, async (c) => {
    const u = me(c);
    const b = await body(c);
    if (typeof b.password !== "string" || !(await verifyPassword(b.password, String(u.password_hash))))
      throw new HttpError(400, "Wrong password", "bad_credentials");
    if (u.role === "admin") {
      const others = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND id <> ? AND banned_at IS NULL`).get(String(u.id)) as Row;
      if (Number(others.n) === 0) throw new HttpError(400, "You're the only admin — make someone else an admin first");
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(String(u.id));
    lbCache.clear();
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- sync

  api.post("/sync", auth, async (c) => {
    const u = me(c);
    const userId = String(u.id);
    limit(`sync:${userId}`, 120, 60);
    const b = await body(c);
    const instruments = Array.isArray(b.instruments) ? b.instruments : [];
    const sessions = Array.isArray(b.sessions) ? b.sessions : [];
    const heartbeats = Array.isArray(b.heartbeats) ? b.heartbeats : [];
    if (instruments.length > SYNC_LIMITS.instruments || sessions.length > SYNC_LIMITS.sessions || heartbeats.length > SYNC_LIMITS.heartbeats)
      throw new HttpError(413, "Sync batch too large", "batch_too_large");

    const t = now();
    const rejected: SyncRejection[] = [];
    const result: SyncResponse = { sessions: 0, heartbeatsInserted: 0, heartbeatsUpdated: 0, duplicates: 0, rejected, serverTime: t };

    tx(db, () => {
      const seq = seqBlock(db, sessions.length + heartbeats.length);
      const upInst = db.prepare(
        `INSERT INTO instruments (user_id, id, name, family, color, is_builtin, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET name = excluded.name, family = excluded.family, color = excluded.color,
           is_builtin = excluded.is_builtin, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
         WHERE excluded.updated_at >= instruments.updated_at`,
      );
      for (const i of instruments) {
        const err = validateInstrument(i);
        if (err) {
          rejected.push({ kind: "instrument", id: String(i?.id ?? "?"), reason: err });
          continue;
        }
        upInst.run(userId, i.id, i.name.trim(), i.family, i.color, i.isBuiltin ? 1 : 0, i.updatedAt, i.deletedAt);
      }

      const getSession = db.prepare(`SELECT updated_at, deleted_at FROM sessions WHERE user_id = ? AND id = ?`);
      const upSession = db.prepare(
        `INSERT INTO sessions (user_id, id, primary_instrument_id, started_at, ended_at, duration_seconds, avg_confidence, source, status, edited, device, platform, created_at, updated_at, deleted_at, received_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET primary_instrument_id = excluded.primary_instrument_id, started_at = excluded.started_at,
           ended_at = excluded.ended_at, duration_seconds = excluded.duration_seconds, avg_confidence = excluded.avg_confidence,
           source = excluded.source, status = excluded.status, edited = excluded.edited, device = excluded.device, platform = excluded.platform,
           updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, seq = excluded.seq`,
      );
      const delSegs = db.prepare(`DELETE FROM segments WHERE user_id = ? AND session_id = ?`);
      const insSeg = db.prepare(
        `INSERT INTO segments (user_id, session_id, id, instrument_id, started_at, ended_at, duration_seconds, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const knownSessions = new Set<string>();
      const deletionChanged: string[] = [];
      for (const s of sessions) {
        const err = validateSession(s, t);
        if (err) {
          rejected.push({ kind: "session", id: String(s?.id ?? "?"), reason: err });
          continue;
        }
        const existing = getSession.get(userId, s.id) as Row | undefined;
        knownSessions.add(s.id);
        // Last writer wins; an older copy from a slow device never overwrites a newer one.
        if (existing && Number(existing.updated_at) > s.updatedAt) continue;
        upSession.run(
          userId, s.id, s.primaryInstrumentId, s.startedAt, s.endedAt, s.durationSeconds, s.avgConfidence, s.source, s.status,
          s.edited ? 1 : 0, s.device, s.platform, s.createdAt, s.updatedAt, s.deletedAt, t, seq(),
        );
        delSegs.run(userId, s.id);
        for (const g of s.segments) insSeg.run(userId, s.id, g.id, g.instrumentId, g.startedAt, g.endedAt, g.durationSeconds, g.source);
        if (existing && (existing.deleted_at == null) !== (s.deletedAt == null)) deletionChanged.push(s.id);
        result.sessions++;
      }

      const sessionExists = db.prepare(`SELECT 1 FROM sessions WHERE user_id = ? AND id = ?`);
      const getHb = db.prepare(`SELECT instrument_id, source FROM heartbeats WHERE user_id = ? AND fields_hash = ?`);
      const insHb = db.prepare(
        `INSERT INTO heartbeats (user_id, client_id, session_id, time, instrument_id, confidence, status, source, detector, device, platform, level_db, fields_hash, received_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      // Corrections relabel a heartbeat but keep its hash (it's the same observation).
      const fixHb = db.prepare(`UPDATE heartbeats SET instrument_id = ?, source = ?, seq = ? WHERE user_id = ? AND fields_hash = ?`);
      let minT = Infinity;
      let maxT = -Infinity;
      for (const h of heartbeats) {
        const err = validateHeartbeat(h, t);
        if (err) {
          rejected.push({ kind: "heartbeat", id: String(h?.id ?? "?"), reason: err });
          continue;
        }
        if (!knownSessions.has(h.sessionId)) {
          if (!sessionExists.get(userId, h.sessionId)) {
            rejected.push({ kind: "heartbeat", id: h.id, reason: "unknown session" });
            continue;
          }
          knownSessions.add(h.sessionId);
        }
        const prev = getHb.get(userId, h.fieldsHash) as Row | undefined;
        if (!prev) {
          insHb.run(userId, h.id, h.sessionId, h.time, h.instrumentId, h.confidence, h.status, h.source, h.detector, h.device, h.platform, h.levelDb, h.fieldsHash, t, seq());
          result.heartbeatsInserted++;
          minT = Math.min(minT, h.time);
          maxT = Math.max(maxT, h.time);
        } else if (prev.instrument_id !== h.instrumentId || prev.source !== h.source) {
          fixHb.run(h.instrumentId, h.source, seq(), userId, h.fieldsHash);
          result.heartbeatsUpdated++;
        } else {
          result.duplicates++;
        }
      }
      if (minT <= maxT) recomputeVerified(db, userId, minT, maxT);
      for (const id of deletionChanged) recomputeSession(db, userId, id);
      db.prepare(`UPDATE users SET last_sync_at = ?, last_seen_at = ? WHERE id = ?`).run(t, t, userId);
    });
    if (result.heartbeatsInserted || result.sessions) lbCache.clear();
    return json<SyncResponse>(c, result);
  });

  /** Sessions (with their segments) by id, for one user. */
  const sessionsWithSegments = (userId: string, rows: Row[]): SyncSession[] => {
    const segStmt = db.prepare(`SELECT * FROM segments WHERE user_id = ? AND session_id = ? ORDER BY started_at, id`);
    return rows.map((r) => toSyncSession(r, segStmt.all(userId, String(r.id)) as Row[]));
  };

  // Download: what changed on the server since the device's last pull. This
  // is how a new device (or a reinstalled app) gets its history back.
  api.get("/sync", auth, (c) => {
    const userId = String(me(c).id);
    limit(`pull:${userId}`, 120, 60);
    const since = intParam(c.req.query("since"), 0, 0, Number.MAX_SAFE_INTEGER);
    const maxSessions = intParam(c.req.query("sessions"), SYNC_LIMITS.pullSessions, 1, SYNC_LIMITS.pullSessions);
    const maxHeartbeats = intParam(c.req.query("heartbeats"), SYNC_LIMITS.pullHeartbeats, 1, SYNC_LIMITS.pullHeartbeats);

    const instruments = (db.prepare(`SELECT * FROM instruments WHERE user_id = ? ORDER BY id`).all(userId) as Row[]).map(toSyncInstrument);
    const sessRows = db.prepare(`SELECT * FROM sessions WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`).all(userId, since, maxSessions) as Row[];
    const hbRows = db.prepare(`SELECT * FROM heartbeats WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`).all(userId, since, maxHeartbeats) as Row[];

    // Every row up to the smallest "last seq" of a full page has been sent;
    // anything sent beyond it is simply sent again next time (merges are idempotent).
    const lastSeq = (rows: Row[]) => (rows.length ? Number(rows[rows.length - 1].seq) : since);
    const full: number[] = [];
    if (sessRows.length >= maxSessions) full.push(lastSeq(sessRows));
    if (hbRows.length >= maxHeartbeats) full.push(lastSeq(hbRows));
    const cursor = full.length ? Math.min(...full) : Math.max(lastSeq(sessRows), lastSeq(hbRows));

    // Heartbeats need their session on the device: include any not already in the page.
    const have = new Set(sessRows.map((r) => String(r.id)));
    const getSession = db.prepare(`SELECT * FROM sessions WHERE user_id = ? AND id = ?`);
    for (const id of new Set(hbRows.map((r) => String(r.session_id)))) {
      if (have.has(id)) continue;
      const r = getSession.get(userId, id) as Row | undefined;
      if (r) {
        sessRows.push(r);
        have.add(id);
      }
    }

    return json<SyncPullResponse>(c, {
      instruments,
      sessions: sessionsWithSegments(userId, sessRows),
      heartbeats: hbRows.map(toSyncHeartbeat),
      cursor,
      more: full.length > 0,
      serverTime: now(),
    });
  });

  // ------------------------------------------------- your data (read API)

  api.get("/me/instruments", auth, (c) => {
    const userId = String(me(c).id);
    const rows = db.prepare(`SELECT * FROM instruments WHERE user_id = ? AND deleted_at IS NULL ORDER BY name`).all(userId) as Row[];
    return json<SyncInstrument[]>(c, rows.map(toSyncInstrument));
  });

  /**
   * Your sessions, newest first. Query: from, to (epoch seconds, on
   * started_at), instrument, limit (≤ 200), before (cursor from nextBefore),
   * deleted=1 to include deleted sessions.
   */
  api.get("/me/sessions", auth, (c) => {
    const userId = String(me(c).id);
    const q = c.req.query();
    const lim = intParam(q.limit, 50, 1, 200);
    const where = ["user_id = ?"];
    const args: (string | number)[] = [userId];
    if (q.deleted !== "1") where.push("deleted_at IS NULL");
    const from = numParam(q.from);
    const to = numParam(q.to);
    if (from !== null) where.push("started_at >= ?"), args.push(from);
    if (to !== null) where.push("started_at < ?"), args.push(to);
    if (q.instrument) {
      where.push("(primary_instrument_id = ? OR EXISTS (SELECT 1 FROM segments g WHERE g.user_id = sessions.user_id AND g.session_id = sessions.id AND g.instrument_id = ?))");
      args.push(q.instrument, q.instrument);
    }
    if (q.before) {
      const [t, id] = q.before.split("|");
      if (!Number.isFinite(Number(t)) || !id) throw new HttpError(400, "Bad cursor");
      where.push("(started_at < ? OR (started_at = ? AND id < ?))");
      args.push(Number(t), Number(t), id);
    }
    const rows = db
      .prepare(`SELECT * FROM sessions WHERE ${where.join(" AND ")} ORDER BY started_at DESC, id DESC LIMIT ?`)
      .all(...args, lim + 1) as Row[];
    const page = rows.slice(0, lim);
    const tail = page[page.length - 1];
    return json<SessionPage>(c, {
      sessions: sessionsWithSegments(userId, page),
      nextBefore: rows.length > lim && tail ? `${Number(tail.started_at)}|${String(tail.id)}` : null,
    });
  });

  api.get("/me/sessions/:id", auth, (c) => {
    const userId = String(me(c).id);
    const r = db.prepare(`SELECT * FROM sessions WHERE user_id = ? AND id = ?`).get(userId, c.req.param("id")) as Row | undefined;
    if (!r) throw new HttpError(404, "No such session", "not_found");
    return json<SyncSession>(c, sessionsWithSegments(userId, [r])[0]);
  });

  /**
   * Your raw heartbeats, oldest first. Query: from, to (epoch seconds),
   * session, limit (≤ 5000), after (cursor from nextAfter).
   */
  api.get("/me/heartbeats", auth, (c) => {
    const userId = String(me(c).id);
    const q = c.req.query();
    const lim = intParam(q.limit, 1000, 1, SYNC_LIMITS.pullHeartbeats);
    const where = ["user_id = ?"];
    const args: (string | number)[] = [userId];
    const from = numParam(q.from);
    const to = numParam(q.to);
    if (from !== null) where.push("time >= ?"), args.push(from);
    if (to !== null) where.push("time < ?"), args.push(to);
    if (q.session) where.push("session_id = ?"), args.push(q.session);
    if (q.after) {
      const [t, rid] = q.after.split("|").map(Number);
      if (!Number.isFinite(t) || !Number.isFinite(rid)) throw new HttpError(400, "Bad cursor");
      where.push("(time > ? OR (time = ? AND rowid_ > ?))");
      args.push(t, t, rid);
    }
    const rows = db
      .prepare(`SELECT * FROM heartbeats WHERE ${where.join(" AND ")} ORDER BY time, rowid_ LIMIT ?`)
      .all(...args, lim + 1) as Row[];
    const page = rows.slice(0, lim);
    const tail = page[page.length - 1];
    return json<HeartbeatPage>(c, {
      heartbeats: page.map(toSyncHeartbeat),
      nextAfter: rows.length > lim && tail ? `${Number(tail.time)}|${Number(tail.rowid_)}` : null,
    });
  });

  // --------------------------------------------------------- leaderboard

  /** Ranked (user_id, verified seconds) for a window — cached for 30 s. */
  const ranking = (period: LeaderboardPeriod, instrumentId: string | null) => {
    const key = `${period}|${instrumentId ?? ""}`;
    const t = now();
    const hit = lbCache.get(key);
    if (hit && t - hit.at < 30) return hit.rows;
    const span = PERIOD_SECONDS[period];
    const from = span ? t - span : 0;
    const rows = db
      .prepare(
        `SELECT h.user_id, SUM(h.verified_seconds) AS secs
         FROM heartbeats h JOIN users u ON u.id = h.user_id
         WHERE h.verified_seconds > 0 AND h.time >= ? ${instrumentId ? "AND h.instrument_id = ?" : ""}
           AND u.banned_at IS NULL AND u.leaderboard_hidden = 0 AND u.show_on_leaderboard = 1
         GROUP BY h.user_id HAVING secs >= 60
         ORDER BY secs DESC, h.user_id`,
      )
      .all(...(instrumentId ? [from, instrumentId] : [from])) as { user_id: string; secs: number }[];
    lbCache.set(key, { at: t, rows });
    return rows;
  };

  const topInstrument = (userId: string, from: number) => {
    const r = db
      .prepare(
        `SELECT instrument_id, SUM(verified_seconds) AS s FROM heartbeats WHERE user_id = ? AND time >= ? AND verified_seconds > 0
         GROUP BY instrument_id ORDER BY s DESC LIMIT 1`,
      )
      .get(userId, from) as Row | undefined;
    if (!r) return null;
    const info = instrumentInfo(userId)(r.instrument_id == null ? null : String(r.instrument_id));
    return info.id === null ? null : { id: info.id, name: info.name, color: info.color };
  };

  api.get("/leaderboard", optionalAuth, (c) => {
    const period = (c.req.query("period") ?? "7d") as LeaderboardPeriod;
    if (!(period in PERIOD_SECONDS)) throw new HttpError(400, "period must be 7d, 30d or all");
    const instrumentId = c.req.query("instrument") || null;
    if (instrumentId && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(instrumentId)) throw new HttpError(400, "Bad instrument");
    const limitN = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
    const t = now();
    const span = PERIOD_SECONDS[period];
    const from = span ? t - span : 0;
    const rows = ranking(period, instrumentId);
    const viewer = c.get("user");
    const users = new Map<string, Row>();
    const getUser = db.prepare(`SELECT id, username, display_name FROM users WHERE id = ?`);
    const entry = (r: { user_id: string; secs: number }, rank: number): LeaderboardEntry => {
      let u = users.get(r.user_id);
      if (!u) users.set(r.user_id, (u = getUser.get(r.user_id) as Row));
      return {
        rank,
        username: String(u.username),
        displayName: String(u.display_name),
        seconds: Math.round(Number(r.secs)),
        topInstrument: topInstrument(r.user_id, from),
        isMe: viewer?.id === r.user_id,
      };
    };
    // Ties share a rank (1, 2, 2, 4 …).
    const ranks: number[] = [];
    rows.forEach((r, i) => ranks.push(i > 0 && Math.round(r.secs) === Math.round(rows[i - 1].secs) ? ranks[i - 1] : i + 1));
    const entries = rows.slice(0, limitN).map((r, i) => entry(r, ranks[i]));
    let mine: LeaderboardEntry | null = entries.find((e) => e.isMe) ?? null;
    if (!mine && viewer) {
      const idx = rows.findIndex((r) => r.user_id === viewer.id);
      if (idx >= 0) mine = entry(rows[idx], ranks[idx]);
    }
    return json<Leaderboard>(c, { period, instrumentId, from, to: t, generatedAt: t, entries, me: mine });
  });

  // ------------------------------------------------------------ profiles

  const rankOf = (userId: string) => {
    const rows = ranking("7d", null);
    const idx = rows.findIndex((r) => r.user_id === userId);
    if (idx < 0) return null;
    let rank = idx + 1;
    while (rank > 1 && Math.round(rows[rank - 2].secs) === Math.round(rows[idx].secs)) rank--;
    return rank;
  };

  api.get("/users/:username", optionalAuth, (c) => {
    const u = db.prepare(`SELECT * FROM users WHERE username = ?`).get(c.req.param("username")) as Row | undefined;
    const viewer = c.get("user");
    const isAdmin = viewer?.role === "admin";
    if (!u || (u.banned_at != null && !isAdmin)) throw new HttpError(404, "No such musician", "not_found");
    const userId = String(u.id);
    const canSee = Number(u.is_public) === 1 || viewer?.id === userId || isAdmin;
    const empty: Profile = {
      user: toPublic(u),
      isPrivate: !canSee,
      stats: { totalSeconds: 0, verifiedSeconds: 0, manualSeconds: 0, sessionCount: 0, last7DaysSeconds: 0, firstPracticeAt: null, lastPracticeAt: null, rank7d: null },
      instruments: [],
      hourly: [],
      recentSessions: [],
    };
    if (!canSee) return json<Profile>(c, empty);

    const t = now();
    const segs = db
      .prepare(
        `SELECT g.instrument_id, g.started_at, g.ended_at, g.duration_seconds, s.source
         FROM segments g JOIN sessions s ON s.user_id = g.user_id AND s.id = g.session_id
         WHERE g.user_id = ? AND s.deleted_at IS NULL AND s.voided_at IS NULL AND g.duration_seconds > 0`,
      )
      .all(userId) as Row[];
    const info = instrumentInfo(userId);
    const byInst = new Map<string | null, number>();
    const buckets = new Map<string, number>();
    const hourlyFrom = t - 400 * 86400;
    let total = 0;
    let manual = 0;
    let last7 = 0;
    let first: number | null = null;
    let last: number | null = null;
    for (const g of segs) {
      const inst = g.instrument_id == null ? null : String(g.instrument_id);
      const a = Number(g.started_at);
      const z = Number(g.ended_at);
      const d = Number(g.duration_seconds);
      total += d;
      if (g.source === "manual") manual += d;
      byInst.set(inst, (byInst.get(inst) ?? 0) + d);
      first = first === null ? a : Math.min(first, a);
      last = last === null ? z : Math.max(last, z);
      const span = z - a;
      if (span <= 0) {
        if (a >= t - 7 * 86400) last7 += d;
        continue;
      }
      last7 += (d * Math.max(0, z - Math.max(a, t - 7 * 86400))) / span;
      if (z < hourlyFrom) continue;
      // Split practised time across UTC hours, proportionally to overlap.
      for (let h = Math.floor(a / 3600) * 3600; h < z; h += 3600) {
        const overlap = Math.min(z, h + 3600) - Math.max(a, h);
        if (overlap <= 0) continue;
        const k = `${h}|${inst ?? ""}`;
        buckets.set(k, (buckets.get(k) ?? 0) + (d * overlap) / span);
      }
    }
    const hourly: HourBucket[] = [...buckets.entries()]
      .map(([k, s]) => {
        const [h, i] = k.split("|");
        return [Number(h), i === "" ? null : i, Math.round(s)] as HourBucket;
      })
      .filter((b) => b[2] > 0)
      .sort((a, b) => a[0] - b[0]);
    const verified = db.prepare(`SELECT COALESCE(SUM(verified_seconds), 0) AS s FROM heartbeats WHERE user_id = ?`).get(userId) as Row;
    const count = db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND deleted_at IS NULL AND voided_at IS NULL AND duration_seconds > 0`).get(userId) as Row;
    const recent = db
      .prepare(
        `SELECT started_at, duration_seconds, primary_instrument_id, source FROM sessions
         WHERE user_id = ? AND deleted_at IS NULL AND voided_at IS NULL AND duration_seconds > 0 ORDER BY started_at DESC LIMIT 8`,
      )
      .all(userId) as Row[];
    return json<Profile>(c, {
      user: toPublic(u),
      isPrivate: false,
      stats: {
        totalSeconds: Math.round(total),
        verifiedSeconds: Math.round(Number(verified.s)),
        manualSeconds: Math.round(manual),
        sessionCount: Number(count.n),
        last7DaysSeconds: Math.round(last7),
        firstPracticeAt: first,
        lastPracticeAt: last,
        rank7d: Number(u.show_on_leaderboard) === 1 && Number(u.leaderboard_hidden) === 0 ? rankOf(userId) : null,
      },
      instruments: [...byInst.entries()]
        .map(([id, s]) => ({ ...info(id), seconds: Math.round(s) }))
        .filter((x) => x.seconds > 0)
        .sort((a, b) => b.seconds - a.seconds),
      hourly,
      recentSessions: recent.map((r) => ({
        startedAt: Number(r.started_at),
        durationSeconds: Number(r.duration_seconds),
        instrumentId: r.primary_instrument_id == null ? null : String(r.primary_instrument_id),
        source: r.source as Profile["recentSessions"][number]["source"],
      })),
    });
  });

  // --------------------------------------------------------------- admin

  const admin = new Hono<{ Variables: Vars }>();
  admin.use("*", adminOnly);

  const adminRow = (u: Row): AdminUserRow => {
    const t = now();
    const v = db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(verified_seconds), 0) AS total,
                COALESCE(SUM(CASE WHEN time >= ? THEN verified_seconds END), 0) AS week
         FROM heartbeats WHERE user_id = ?`,
      )
      .get(t - 7 * 86400, String(u.id)) as Row;
    return {
      id: String(u.id),
      username: String(u.username),
      displayName: String(u.display_name),
      role: u.role === "admin" ? "admin" : "user",
      createdAt: Number(u.created_at),
      lastSeenAt: u.last_seen_at == null ? null : Number(u.last_seen_at),
      lastSyncAt: u.last_sync_at == null ? null : Number(u.last_sync_at),
      bannedAt: u.banned_at == null ? null : Number(u.banned_at),
      banReason: u.ban_reason == null ? null : String(u.ban_reason),
      leaderboardHidden: Number(u.leaderboard_hidden) === 1,
      heartbeatCount: Number(v.n),
      verified7dSeconds: Math.round(Number(v.week)),
      verifiedAllSeconds: Math.round(Number(v.total)),
    };
  };

  const target = (c: C) => {
    const u = userById(c.req.param("id") ?? "");
    if (!u) throw new HttpError(404, "No such user", "not_found");
    return u;
  };

  admin.get("/overview", (c) => {
    const t = now();
    const q = (sql: string, ...p: number[]) => Number((db.prepare(sql).get(...p) as Row).n);
    return json<AdminOverview>(c, {
      users: q(`SELECT COUNT(*) AS n FROM users`),
      banned: q(`SELECT COUNT(*) AS n FROM users WHERE banned_at IS NOT NULL`),
      hidden: q(`SELECT COUNT(*) AS n FROM users WHERE leaderboard_hidden = 1`),
      admins: q(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`),
      heartbeats: q(`SELECT COUNT(*) AS n FROM heartbeats`),
      activeLast24h: q(`SELECT COUNT(*) AS n FROM users WHERE last_seen_at >= ?`, t - 86400),
      verifiedLast7dSeconds: Math.round(q(`SELECT COALESCE(SUM(verified_seconds), 0) AS n FROM heartbeats WHERE time >= ? AND verified_seconds > 0`, t - 7 * 86400)),
    });
  });

  admin.get("/users", (c) => {
    const q = (c.req.query("q") ?? "").trim();
    const filter = c.req.query("filter") ?? "all";
    const where: string[] = [];
    const params: string[] = [];
    if (q) {
      where.push(`(username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')`);
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like);
    }
    if (filter === "banned") where.push(`banned_at IS NOT NULL`);
    else if (filter === "hidden") where.push(`leaderboard_hidden = 1`);
    else if (filter === "admins") where.push(`role = 'admin'`);
    const rows = db
      .prepare(`SELECT * FROM users ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 500`)
      .all(...params) as Row[];
    const out = rows.map(adminRow);
    if (c.req.query("sort") === "verified7d") out.sort((a, b) => b.verified7dSeconds - a.verified7dSeconds);
    return json<AdminUserRow[]>(c, out);
  });

  admin.get("/users/:id", (c) => {
    const u = target(c);
    const userId = String(u.id);
    const devices = db
      .prepare(
        `SELECT device, platform, detector, COUNT(*) AS n, MIN(time) AS first, MAX(time) AS last FROM heartbeats WHERE user_id = ?
         GROUP BY device, platform, detector ORDER BY last DESC`,
      )
      .all(userId) as Row[];
    const sessions = db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM heartbeats h WHERE h.user_id = s.user_id AND h.session_id = s.id) AS hb,
                (SELECT COALESCE(SUM(verified_seconds), 0) FROM heartbeats h WHERE h.user_id = s.user_id AND h.session_id = s.id) AS ver
         FROM sessions s WHERE s.user_id = ? ORDER BY s.started_at DESC LIMIT 300`,
      )
      .all(userId) as Row[];
    const info = instrumentInfo(userId);
    const instIds = db.prepare(`SELECT DISTINCT instrument_id FROM heartbeats WHERE user_id = ? AND instrument_id IS NOT NULL`).all(userId) as Row[];
    const instruments = new Map<string, { id: string; name: string; color: string }>();
    for (const r of [...instIds, ...(db.prepare(`SELECT id AS instrument_id FROM instruments WHERE user_id = ?`).all(userId) as Row[])]) {
      const i = info(String(r.instrument_id));
      instruments.set(i.id!, { id: i.id!, name: i.name, color: i.color });
    }
    const banner = u.banned_by ? userById(String(u.banned_by)) : null;
    return json<AdminUserDetail>(c, {
      user: {
        ...adminRow(u),
        bio: String(u.bio),
        timezone: String(u.timezone),
        isPublic: Number(u.is_public) === 1,
        showOnLeaderboard: Number(u.show_on_leaderboard) === 1,
        bannedBy: banner ? String(banner.username) : null,
      },
      signals: fraudSignals(db, userId, now()),
      devices: devices.map((d) => ({
        device: String(d.device),
        platform: String(d.platform),
        detector: String(d.detector),
        heartbeats: Number(d.n),
        first: Number(d.first),
        last: Number(d.last),
      })),
      sessions: sessions.map(
        (s): AdminSessionRow => ({
          id: String(s.id),
          startedAt: Number(s.started_at),
          endedAt: Number(s.ended_at),
          durationSeconds: Number(s.duration_seconds),
          verifiedSeconds: Math.round(Number(s.ver)),
          primaryInstrumentId: s.primary_instrument_id == null ? null : String(s.primary_instrument_id),
          source: s.source as AdminSessionRow["source"],
          status: s.status as AdminSessionRow["status"],
          edited: Number(s.edited) === 1,
          device: String(s.device),
          platform: String(s.platform),
          heartbeatCount: Number(s.hb),
          deletedAt: s.deleted_at == null ? null : Number(s.deleted_at),
          voidedAt: s.voided_at == null ? null : Number(s.voided_at),
          receivedAt: Number(s.received_at),
        }),
      ),
      instruments: [...instruments.values()],
    });
  });

  admin.get("/users/:id/heartbeats", (c) => {
    const u = target(c);
    const from = Number(c.req.query("from") ?? 0) || 0;
    const to = Number(c.req.query("to") ?? 4e9) || 4e9;
    const sessionId = c.req.query("session") || null;
    const lim = Math.min(5000, Math.max(1, Number(c.req.query("limit") ?? 500) || 500));
    const before = c.req.query("before");
    const where = [`user_id = ?`, `time >= ?`, `time < ?`];
    const params: (string | number)[] = [String(u.id), from, to];
    if (sessionId) {
      where.push(`session_id = ?`);
      params.push(sessionId);
    }
    const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM heartbeats WHERE ${where.join(" AND ")}`).get(...params) as Row).n);
    if (before) {
      const [bt, br] = before.split("_").map(Number);
      if (!Number.isFinite(bt) || !Number.isFinite(br)) throw new HttpError(400, "Bad cursor");
      where.push(`(time < ? OR (time = ? AND rowid_ < ?))`);
      params.push(bt, bt, br);
    }
    const rows = db
      .prepare(`SELECT * FROM heartbeats WHERE ${where.join(" AND ")} ORDER BY time DESC, rowid_ DESC LIMIT ?`)
      .all(...params, lim) as Row[];
    const lastRow = rows[rows.length - 1];
    return json<AdminHeartbeatPage>(c, {
      total,
      nextBefore: rows.length === lim && lastRow ? `${lastRow.time}_${lastRow.rowid_}` : null,
      heartbeats: rows.map(
        (r): AdminHeartbeat => ({
          id: String(r.client_id),
          sessionId: String(r.session_id),
          time: Number(r.time),
          receivedAt: Number(r.received_at),
          instrumentId: r.instrument_id == null ? null : String(r.instrument_id),
          confidence: Number(r.confidence),
          status: r.status as AdminHeartbeat["status"],
          source: r.source as AdminHeartbeat["source"],
          detector: String(r.detector),
          device: String(r.device),
          platform: String(r.platform),
          levelDb: r.level_db == null ? null : Number(r.level_db),
          verifiedSeconds: Number(r.verified_seconds),
        }),
      ),
    });
  });

  admin.post("/users/:id/ban", async (c) => {
    const u = target(c);
    const a = me(c);
    const b = await body(c);
    const reason = cleanText(b.reason, 500);
    if (!reason) throw new HttpError(400, "Give a reason — the user sees it when they try to sign in");
    if (u.id === a.id) throw new HttpError(400, "You can't ban yourself");
    if (u.role === "admin") throw new HttpError(400, "Remove their admin role before banning an admin");
    tx(db, () => {
      db.prepare(`UPDATE users SET banned_at = ?, ban_reason = ?, banned_by = ?, updated_at = ? WHERE id = ?`).run(now(), reason, String(a.id), now(), String(u.id));
      db.prepare(`DELETE FROM auth_tokens WHERE user_id = ?`).run(String(u.id));
      audit(a, u, "ban", reason);
    });
    lbCache.clear();
    return json<AdminUserRow>(c, adminRow(userById(String(u.id))!));
  });

  admin.post("/users/:id/unban", async (c) => {
    const u = target(c);
    const a = me(c);
    const b = await body(c).catch(() => ({}) as Record<string, unknown>);
    tx(db, () => {
      db.prepare(`UPDATE users SET banned_at = NULL, ban_reason = NULL, banned_by = NULL, updated_at = ? WHERE id = ?`).run(now(), String(u.id));
      audit(a, u, "unban", cleanText(b.reason, 500) ?? "");
    });
    lbCache.clear();
    return json<AdminUserRow>(c, adminRow(userById(String(u.id))!));
  });

  admin.patch("/users/:id", async (c) => {
    const u = target(c);
    const a = me(c);
    const b = await body(c);
    const reason = cleanText(b.reason, 500) ?? "";
    tx(db, () => {
      if (b.leaderboardHidden !== undefined) {
        if (typeof b.leaderboardHidden !== "boolean") throw new HttpError(400, "leaderboardHidden must be true or false");
        db.prepare(`UPDATE users SET leaderboard_hidden = ?, updated_at = ? WHERE id = ?`).run(b.leaderboardHidden ? 1 : 0, now(), String(u.id));
        audit(a, u, b.leaderboardHidden ? "hide_from_leaderboard" : "show_on_leaderboard", reason);
      }
      if (b.role !== undefined) {
        if (b.role !== "admin" && b.role !== "user") throw new HttpError(400, "role must be admin or user");
        if (u.id === a.id && b.role !== "admin") throw new HttpError(400, "You can't remove your own admin role");
        if (b.role === "admin" && u.banned_at != null) throw new HttpError(400, "Unban the user first");
        db.prepare(`UPDATE users SET role = ?, updated_at = ? WHERE id = ?`).run(b.role, now(), String(u.id));
        audit(a, u, b.role === "admin" ? "make_admin" : "remove_admin", reason);
      }
    });
    lbCache.clear();
    return json<AdminUserRow>(c, adminRow(userById(String(u.id))!));
  });

  const setVoid = (voided: boolean) => async (c: C) => {
    const u = target(c);
    const a = me(c);
    const sid = c.req.param("sid") ?? "";
    const b = await body(c).catch(() => ({}) as Record<string, unknown>);
    const reason = cleanText(b.reason, 500);
    if (voided && !reason) throw new HttpError(400, "Give a reason for voiding the session");
    tx(db, () => {
      const r = db
        .prepare(`UPDATE sessions SET voided_at = ?, voided_by = ? WHERE user_id = ? AND id = ?`)
        .run(voided ? now() : null, voided ? String(a.id) : null, String(u.id), sid);
      if (r.changes !== 1) throw new HttpError(404, "No such session");
      recomputeSession(db, String(u.id), sid);
      audit(a, u, voided ? "void_session" : "restore_session", reason ?? "", { sessionId: sid });
    });
    lbCache.clear();
    return c.json({ ok: true });
  };
  admin.post("/users/:id/sessions/:sid/void", setVoid(true));
  admin.post("/users/:id/sessions/:sid/unvoid", setVoid(false));

  admin.post("/users/:id/recompute", (c) => {
    const u = target(c);
    const changed = tx(db, () => recomputeAll(db, String(u.id)));
    lbCache.clear();
    return c.json({ ok: true, changed });
  });

  admin.get("/audit", (c) => {
    const lim = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
    const userId = c.req.query("user");
    const rows = db
      .prepare(`SELECT * FROM admin_actions ${userId ? "WHERE target_user_id = ?" : ""} ORDER BY created_at DESC LIMIT ?`)
      .all(...(userId ? [userId, lim] : [lim])) as Row[];
    return json<AdminAuditEntry[]>(
      c,
      rows.map((r) => ({
        id: String(r.id),
        adminUsername: String(r.admin_username),
        targetUsername: r.target_username == null ? null : String(r.target_username),
        action: String(r.action),
        reason: String(r.reason),
        payload: JSON.parse(String(r.payload)),
        createdAt: Number(r.created_at),
      })),
    );
  });

  api.route("/admin", admin);
  app.route(API_PREFIX, api);
  app.all(`${API_PREFIX}/*`, (c) => c.json({ error: "Not found" }, 404));
  return app;
}

export type JamTimeApp = ReturnType<typeof createApp>;
