import type { SyncHeartbeat, SyncInstrument, SyncSegment, SyncSession } from "../src/core/api";
import { SYNC_LIMITS } from "../src/core/api";

/**
 * Hand-rolled validation for untrusted sync payloads. Each item is checked
 * independently: one bad heartbeat is rejected (and reported back) without
 * failing the whole batch, so a buggy client can't wedge its sync queue.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const INSTRUMENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HASH = /^[0-9a-f]{8,64}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const FAMILIES = new Set(["keyboard", "woodwind", "brass", "strings", "percussion", "other"]);
const DETECTION_SOURCES = new Set(["auto", "manual", "corrected", "import"]);
const SESSION_SOURCES = new Set(["auto", "manual", "mixed"]);

/** Earliest plausible timestamp (2020-01-01) — older data is a bug or a forgery. */
export const MIN_TIME = 1577836800;
/** Allowed clock skew into the future. */
export const FUTURE_SKEW = 300;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const optInstrument = (v: unknown) => v === null || (typeof v === "string" && INSTRUMENT_ID.test(v));

export function checkTime(t: unknown, now: number): string | null {
  if (!isNum(t)) return "time is not a number";
  if (t < MIN_TIME) return "time is before 2020";
  if (t > now + FUTURE_SKEW) return "time is in the future";
  return null;
}

export function validateHeartbeat(v: unknown, now: number): string | null {
  if (!v || typeof v !== "object") return "not an object";
  const h = v as Partial<SyncHeartbeat>;
  if (!isStr(h.id, 64) || !ID.test(h.id)) return "bad id";
  if (!isStr(h.sessionId, 64) || !ID.test(h.sessionId)) return "bad sessionId";
  const t = checkTime(h.time, now);
  if (t) return t;
  if (!optInstrument(h.instrumentId)) return "bad instrumentId";
  if (!isNum(h.confidence) || h.confidence < 0 || h.confidence > 1) return "confidence must be within 0..1";
  if (h.status !== "playing" && h.status !== "paused") return "bad status";
  if (!DETECTION_SOURCES.has(String(h.source))) return "bad source";
  if (!isStr(h.detector, 64) || !h.detector) return "bad detector";
  if (!isStr(h.device, 64) || !isStr(h.platform, 64)) return "bad device/platform";
  if (h.levelDb !== null && (!isNum(h.levelDb) || h.levelDb < -200 || h.levelDb > 20)) return "bad levelDb";
  if (!isStr(h.fieldsHash, 64) || !HASH.test(h.fieldsHash)) return "bad fieldsHash";
  return null;
}

function validateSegment(v: unknown, now: number): string | null {
  if (!v || typeof v !== "object") return "segment is not an object";
  const g = v as Partial<SyncSegment>;
  if (!isStr(g.id, 64) || !ID.test(g.id)) return "bad segment id";
  if (!optInstrument(g.instrumentId)) return "bad segment instrumentId";
  const a = checkTime(g.startedAt, now) ?? checkTime(g.endedAt, now);
  if (a) return `segment ${a}`;
  if (g.endedAt! < g.startedAt!) return "segment ends before it starts";
  if (!isNum(g.durationSeconds) || g.durationSeconds < 0) return "bad segment duration";
  if (g.durationSeconds > g.endedAt! - g.startedAt! + 1) return "segment duration exceeds its span";
  if (!DETECTION_SOURCES.has(String(g.source))) return "bad segment source";
  return null;
}

export function validateSession(v: unknown, now: number): string | null {
  if (!v || typeof v !== "object") return "not an object";
  const s = v as Partial<SyncSession>;
  if (!isStr(s.id, 64) || !ID.test(s.id)) return "bad id";
  if (!optInstrument(s.primaryInstrumentId)) return "bad primaryInstrumentId";
  const a = checkTime(s.startedAt, now) ?? checkTime(s.endedAt, now);
  if (a) return a;
  if (s.endedAt! < s.startedAt!) return "ends before it starts";
  if (!isNum(s.durationSeconds) || s.durationSeconds < 0) return "bad duration";
  if (s.durationSeconds > s.endedAt! - s.startedAt! + 1) return "duration exceeds the session's span";
  if (s.avgConfidence !== null && (!isNum(s.avgConfidence) || s.avgConfidence < 0 || s.avgConfidence > 1)) return "bad avgConfidence";
  if (!SESSION_SOURCES.has(String(s.source))) return "bad source";
  if (s.status !== "active" && s.status !== "completed") return "bad status";
  if (typeof s.edited !== "boolean") return "bad edited flag";
  if (!isStr(s.device, 64) || !isStr(s.platform, 64)) return "bad device/platform";
  if (!isNum(s.createdAt) || !isNum(s.updatedAt)) return "bad timestamps";
  if (s.deletedAt !== null && !isNum(s.deletedAt)) return "bad deletedAt";
  if (!Array.isArray(s.segments) || s.segments.length > SYNC_LIMITS.segmentsPerSession) return "bad segments";
  for (const g of s.segments) {
    const e = validateSegment(g, now);
    if (e) return e;
  }
  return null;
}

export function validateInstrument(v: unknown): string | null {
  if (!v || typeof v !== "object") return "not an object";
  const i = v as Partial<SyncInstrument>;
  if (!isStr(i.id, 64) || !INSTRUMENT_ID.test(i.id)) return "bad id";
  if (!isStr(i.name, 60) || !i.name.trim()) return "bad name";
  if (!FAMILIES.has(String(i.family))) return "bad family";
  if (!isStr(i.color, 7) || !HEX.test(i.color)) return "bad color";
  if (typeof i.isBuiltin !== "boolean") return "bad isBuiltin";
  if (!isNum(i.updatedAt)) return "bad updatedAt";
  if (i.deletedAt !== null && !isNum(i.deletedAt)) return "bad deletedAt";
  return null;
}

/** Strips control characters and trims; returns null if nothing is left. */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return t.length > 0 && t.length <= max ? t : null;
}

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
