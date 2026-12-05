/**
 * Core domain types for JamTime.
 *
 * Mirrors Hackatime's split between *source-of-truth* data (heartbeats,
 * user-authored sessions) and *derived* data (durations, statistics), adapted
 * for musical practice: a heartbeat is "the microphone heard instrument X with
 * confidence C at time T", not "the editor touched file F".
 *
 * All timestamps are epoch **seconds** (float), like Hackatime's
 * `heartbeats.time`, so they are easy to compare across devices and survive
 * JSON round trips without precision issues.
 */

export type InstrumentId = string;

export type InstrumentFamily = "keyboard" | "woodwind" | "brass" | "strings" | "percussion" | "other";

export interface Instrument {
  id: InstrumentId;
  name: string;
  family: InstrumentFamily;
  /** Hex colour used across charts and badges. */
  color: string;
  /** AudioSet/YAMNet display names that count as evidence for this instrument. */
  modelLabels: string[];
  enabled: boolean;
  /** Per-instrument override for the minimum classification confidence (0..1). */
  minConfidence: number | null;
  isBuiltin: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Where a heartbeat's instrument attribution came from. */
export type DetectionSource =
  /** Automatic microphone classification. */
  | "auto"
  /** User locked/selected the instrument while tracking (activity still auto-detected). */
  | "manual"
  /** A past heartbeat whose instrument was corrected by the user. */
  | "corrected"
  /** Imported from a backup/another device. */
  | "import";

export type HeartbeatStatus = "playing" | "paused";

export interface PracticeHeartbeat {
  id: string;
  userId: string;
  sessionId: string;
  time: number;
  /** null = musical activity detected but instrument could not be identified. */
  instrumentId: InstrumentId | null;
  confidence: number;
  status: HeartbeatStatus;
  source: DetectionSource;
  /** Detector implementation, e.g. "yamnet-mediapipe/1". */
  detector: string;
  device: string;
  platform: string;
  /** Mean input level (dBFS) for the window this heartbeat summarises. */
  levelDb: number | null;
  /** Monotonic counter of instrument segments inside the session (hint only; segments are re-derived). */
  segmentHint: number;
  /** Deterministic identity used for de-duplication (see core/hash.ts). */
  fieldsHash: string;
  createdAt: number;
}

export type SessionSource = "auto" | "manual" | "mixed";
export type SessionStatus = "active" | "completed";

export interface SessionSegment {
  id: string;
  sessionId: string;
  instrumentId: InstrumentId | null;
  startedAt: number;
  endedAt: number;
  /** Active (practised) seconds inside [startedAt, endedAt]; pauses are excluded. */
  durationSeconds: number;
  avgConfidence: number | null;
  heartbeatCount: number;
  source: DetectionSource;
}

export interface PracticeSession {
  id: string;
  userId: string;
  /** Instrument with the most practised time in the session. */
  primaryInstrumentId: InstrumentId | null;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  avgConfidence: number | null;
  source: SessionSource;
  status: SessionStatus;
  /** True once a user edited the session; its segments are then authoritative over heartbeats. */
  edited: boolean;
  device: string;
  platform: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface SessionWithSegments extends PracticeSession {
  segments: SessionSegment[];
  notes: PracticeNote[];
}

export interface PracticeNote {
  id: string;
  sessionId: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export type GoalPeriod = "day" | "week" | "month";

export interface PracticeGoal {
  id: string;
  userId: string;
  period: GoalPeriod;
  targetSeconds: number;
  /** null = any instrument. */
  instrumentId: InstrumentId | null;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export type PracticeEventType =
  | "mic_started"
  | "mic_stopped"
  | "mic_permission_denied"
  | "session_started"
  | "session_resumed"
  | "session_ended"
  | "playing_started"
  | "playing_paused"
  | "instrument_changed"
  | "instrument_locked"
  | "instrument_unlocked"
  | "correction_applied"
  | "session_edited"
  | "session_deleted"
  | "manual_session_added"
  | "recovered_after_restart";

export interface PracticeEvent {
  id: string;
  userId: string;
  sessionId: string | null;
  time: number;
  type: PracticeEventType;
  payload: Record<string, unknown>;
}
