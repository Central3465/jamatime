/**
 * Wire types shared by the JamTime server (server/) and the app's account
 * client (src/account/). Timestamps are epoch seconds like everywhere else.
 */
import type { DetectionSource, HeartbeatStatus, InstrumentFamily, SessionSource, SessionStatus } from "./types";

export const API_PREFIX = "/api/v1";

export type Role = "user" | "admin";

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  role: Role;
  createdAt: number;
}

export interface Me extends PublicUser {
  timezone: string;
  isPublic: boolean;
  showOnLeaderboard: boolean;
  lastSyncAt: number | null;
}

export interface AuthResponse {
  token: string;
  user: Me;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
}

export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  timezone?: string;
  isPublic?: boolean;
  showOnLeaderboard?: boolean;
}

export interface TokenInfo {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number;
  current: boolean;
}

// ------------------------------------------------------------------ sync

export interface SyncInstrument {
  id: string;
  name: string;
  family: InstrumentFamily;
  color: string;
  isBuiltin: boolean;
  updatedAt: number;
  deletedAt: number | null;
}

export interface SyncSegment {
  id: string;
  instrumentId: string | null;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  source: DetectionSource;
}

export interface SyncSession {
  id: string;
  primaryInstrumentId: string | null;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  avgConfidence: number | null;
  source: SessionSource;
  status: SessionStatus;
  edited: boolean;
  device: string;
  platform: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  segments: SyncSegment[];
}

export interface SyncHeartbeat {
  id: string;
  sessionId: string;
  time: number;
  instrumentId: string | null;
  confidence: number;
  status: HeartbeatStatus;
  source: DetectionSource;
  detector: string;
  device: string;
  platform: string;
  levelDb: number | null;
  fieldsHash: string;
}

export interface SyncRequest {
  instruments: SyncInstrument[];
  sessions: SyncSession[];
  heartbeats: SyncHeartbeat[];
}

export interface SyncRejection {
  kind: "instrument" | "session" | "heartbeat";
  id: string;
  reason: string;
}

export interface SyncResponse {
  sessions: number;
  heartbeatsInserted: number;
  heartbeatsUpdated: number;
  duplicates: number;
  rejected: SyncRejection[];
  serverTime: number;
}

/**
 * GET /sync?since=<cursor>: everything on the server that changed after
 * `cursor` (0 = everything). Instruments are always sent in full (there are
 * only a few); sessions arrive with their segments, and every session a
 * heartbeat belongs to is included. Pass `cursor` back as `since` until
 * `more` is false.
 */
export interface SyncPullResponse {
  instruments: SyncInstrument[];
  sessions: SyncSession[];
  heartbeats: SyncHeartbeat[];
  cursor: number;
  more: boolean;
  serverTime: number;
}

/** GET /me/sessions: newest first. Pass `nextBefore` as `before` for the next page. */
export interface SessionPage {
  sessions: SyncSession[];
  nextBefore: string | null;
}

/** GET /me/heartbeats: oldest first. Pass `nextAfter` as `after` for the next page. */
export interface HeartbeatPage {
  heartbeats: SyncHeartbeat[];
  nextAfter: string | null;
}

/** Limits enforced by the server; the client batches below them. */
export const SYNC_LIMITS = {
  heartbeats: 5000,
  /** Most sessions / heartbeats one pull (GET /sync) returns. */
  pullSessions: 500,
  pullHeartbeats: 5000,
  sessions: 500,
  instruments: 200,
  segmentsPerSession: 200,
} as const;

// ----------------------------------------------------------- leaderboard

export type LeaderboardPeriod = "7d" | "30d" | "all";

export interface LeaderboardEntry {
  rank: number;
  username: string;
  displayName: string;
  seconds: number;
  topInstrument: { id: string; name: string; color: string } | null;
  isMe: boolean;
}

export interface Leaderboard {
  period: LeaderboardPeriod;
  instrumentId: string | null;
  from: number;
  to: number;
  generatedAt: number;
  entries: LeaderboardEntry[];
  /** The caller's own row, even when outside the top entries (null if not ranked). */
  me: LeaderboardEntry | null;
}

// ---------------------------------------------------------------- profile

export interface ProfileInstrument {
  id: string | null;
  name: string;
  color: string;
  seconds: number;
}

/** [hour start (epoch s, UTC hour boundary), instrument id, practised seconds]. */
export type HourBucket = [number, string | null, number];

export interface Profile {
  user: PublicUser;
  isPrivate: boolean;
  stats: {
    /** Everything the user's app counts, including manual and edited sessions. */
    totalSeconds: number;
    /** Microphone-verified time derived from heartbeats (what the leaderboard ranks). */
    verifiedSeconds: number;
    manualSeconds: number;
    sessionCount: number;
    last7DaysSeconds: number;
    firstPracticeAt: number | null;
    lastPracticeAt: number | null;
    rank7d: number | null;
  };
  instruments: ProfileInstrument[];
  hourly: HourBucket[];
  recentSessions: { startedAt: number; durationSeconds: number; instrumentId: string | null; source: SessionSource }[];
}

// ------------------------------------------------------------------ admin

export interface AdminUserRow {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  createdAt: number;
  lastSeenAt: number | null;
  lastSyncAt: number | null;
  bannedAt: number | null;
  banReason: string | null;
  leaderboardHidden: boolean;
  heartbeatCount: number;
  verified7dSeconds: number;
  verifiedAllSeconds: number;
}

export type SignalSeverity = "info" | "warn" | "high";

export interface FraudSignal {
  id: string;
  severity: SignalSeverity;
  title: string;
  detail: string;
}

export interface AdminSessionRow {
  id: string;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  verifiedSeconds: number;
  primaryInstrumentId: string | null;
  source: SessionSource;
  status: SessionStatus;
  edited: boolean;
  device: string;
  platform: string;
  heartbeatCount: number;
  deletedAt: number | null;
  voidedAt: number | null;
  receivedAt: number;
}

export interface AdminUserDetail {
  user: AdminUserRow & { bio: string; timezone: string; isPublic: boolean; showOnLeaderboard: boolean; bannedBy: string | null };
  signals: FraudSignal[];
  devices: { device: string; platform: string; detector: string; heartbeats: number; first: number; last: number }[];
  sessions: AdminSessionRow[];
  instruments: { id: string; name: string; color: string }[];
}

export interface AdminHeartbeat {
  id: string;
  sessionId: string;
  time: number;
  receivedAt: number;
  instrumentId: string | null;
  confidence: number;
  status: HeartbeatStatus;
  source: DetectionSource;
  detector: string;
  device: string;
  platform: string;
  levelDb: number | null;
  verifiedSeconds: number;
}

export interface AdminHeartbeatPage {
  heartbeats: AdminHeartbeat[];
  /** Opaque cursor: pass as `before` to fetch older heartbeats; null when there are none. */
  nextBefore: string | null;
  total: number;
}

export interface AdminAuditEntry {
  id: string;
  adminUsername: string;
  targetUsername: string | null;
  action: string;
  reason: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface AdminOverview {
  users: number;
  banned: number;
  hidden: number;
  admins: number;
  heartbeats: number;
  activeLast24h: number;
  verifiedLast7dSeconds: number;
}

export const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;
