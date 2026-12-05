import type { WeekStart } from "./time";

export type ThemePreference = "system" | "dark" | "light";

export interface AppSettings {
  displayName: string;
  theme: ThemePreference;
  /** 0..1 — higher picks up quieter playing (lower activity threshold above the noise floor). */
  sensitivity: number;
  /** Minimum instrument confidence (0..1) before a detection is trusted. */
  minConfidence: number;
  /** Silence (s) tolerated between notes before playing is considered paused. */
  gracePeriodSeconds: number;
  /** Interval (s) between heartbeats while playing. */
  heartbeatIntervalSeconds: number;
  /** Max gap (s) between heartbeats counted as continuous practice. */
  durationTimeoutSeconds: number;
  /** Idle minutes after which a practice session is closed. */
  sessionGapMinutes: number;
  /** Minutes per day needed to extend a streak. */
  streakMinMinutes: number;
  weekStart: WeekStart;
  /** Ignore audio that looks like recorded/produced music or several instruments at once. */
  ignoreLikelyRecordings: boolean;
  /** Pause tracking while speech dominates. */
  ignoreSpeech: boolean;
  /** Count music whose instrument couldn't be identified (as "Unidentified"). */
  trackUnidentified: boolean;
  /** Days to keep raw heartbeats after a session is finalised (segments are kept forever). */
  heartbeatRetentionDays: number;
  /** Show raw model labels in the live view. */
  showModelDebug: boolean;
  /** Browser input processing; off by default because it distorts instruments. */
  micNoiseSuppression: boolean;
  onboardingDone: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  displayName: "Musician",
  theme: "system",
  sensitivity: 0.5,
  minConfidence: 0.2,
  gracePeriodSeconds: 6,
  heartbeatIntervalSeconds: 5,
  durationTimeoutSeconds: 15,
  sessionGapMinutes: 5,
  streakMinMinutes: 10,
  weekStart: 1,
  ignoreLikelyRecordings: true,
  ignoreSpeech: true,
  trackUnidentified: false,
  heartbeatRetentionDays: 90,
  showModelDebug: false,
  micNoiseSuppression: false,
  onboardingDone: false,
};

type Validator = (v: unknown) => boolean;
const num = (min: number, max: number): Validator => (v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const bool: Validator = (v) => typeof v === "boolean";

const VALIDATORS: { [K in keyof AppSettings]: Validator } = {
  displayName: (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 60,
  theme: (v) => v === "system" || v === "dark" || v === "light",
  sensitivity: num(0, 1),
  minConfidence: num(0.01, 0.95),
  gracePeriodSeconds: num(1, 30),
  heartbeatIntervalSeconds: num(2, 30),
  durationTimeoutSeconds: num(5, 120),
  sessionGapMinutes: num(1, 120),
  streakMinMinutes: num(1, 240),
  weekStart: (v) => v === 0 || v === 1,
  ignoreLikelyRecordings: bool,
  ignoreSpeech: bool,
  trackUnidentified: bool,
  heartbeatRetentionDays: num(1, 3650),
  showModelDebug: bool,
  micNoiseSuppression: bool,
  onboardingDone: bool,
};

export function isValidSetting<K extends keyof AppSettings>(key: K, value: unknown): value is AppSettings[K] {
  return key in VALIDATORS && VALIDATORS[key](value);
}

/** The duration timeout must cover a heartbeat interval plus a full grace period. */
export function effectiveTimeout(s: AppSettings): number {
  return Math.max(s.durationTimeoutSeconds, s.heartbeatIntervalSeconds + s.gracePeriodSeconds + 2);
}
