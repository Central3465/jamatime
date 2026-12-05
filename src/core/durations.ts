import type { DetectionSource, InstrumentId, PracticeHeartbeat } from "./types";

/**
 * Heartbeat → duration derivation. This is JamTime's adaptation of
 * Hackatime's `Heartbeatable` concern:
 *
 *  - heartbeats are ordered deterministically by (time, id);
 *  - the first heartbeat of a span contributes zero;
 *  - each later heartbeat contributes the gap since the previous heartbeat,
 *    attributed to the *current* heartbeat's instrument
 *    (Hackatime's `attributed_durations_by`);
 *  - a gap longer than the timeout splits the span.
 *
 * One deliberate difference: Hackatime credits up to the timeout for a gap
 * that exceeds it, because editor plugins send sparse heartbeats (~2 min).
 * JamTime's tracker emits dense heartbeats (every few seconds while sound is
 * heard, plus one at the last audible moment before a pause), so a gap over
 * the timeout means silence or a crash and contributes **nothing**. That
 * keeps silence out of practice time.
 *
 * An explicit `paused` heartbeat always ends the current span.
 */

export interface DurationOptions {
  /** Longest gap (s) between heartbeats still counted as continuous playing. */
  timeoutSeconds: number;
}

export const DEFAULT_TIMEOUT_SECONDS = 15;

export interface DerivedSegment {
  instrumentId: InstrumentId | null;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  confidenceSum: number;
  heartbeatCount: number;
  sources: Set<DetectionSource>;
}

type HeartbeatLike = Pick<
  PracticeHeartbeat,
  "id" | "time" | "instrumentId" | "confidence" | "status" | "source" | "fieldsHash"
>;

/** Sort by (time, id) and drop duplicates by fields hash. Invalid timestamps are discarded. */
export function normalizeHeartbeats<T extends HeartbeatLike>(heartbeats: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const hb of heartbeats) {
    if (!Number.isFinite(hb.time) || hb.time <= 0) continue;
    if (seen.has(hb.fieldsHash)) continue;
    seen.add(hb.fieldsHash);
    out.push(hb);
  }
  out.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

/**
 * Derive instrument segments from heartbeats. Consecutive heartbeats of the
 * same instrument with gaps ≤ timeout form one segment. Zero-length segments
 * (a single isolated heartbeat) are dropped.
 */
export function deriveSegments(heartbeats: readonly HeartbeatLike[], opts: DurationOptions): DerivedSegment[] {
  const ordered = normalizeHeartbeats(heartbeats);
  const segments: DerivedSegment[] = [];
  let current: DerivedSegment | null = null;
  let prev: HeartbeatLike | null = null;

  const close = () => {
    if (current && current.durationSeconds > 0) segments.push(current);
    current = null;
  };

  for (const hb of ordered) {
    if (hb.status !== "playing") {
      close();
      prev = null;
      continue;
    }
    const gap = prev ? hb.time - prev.time : Infinity;
    if (!prev || gap > opts.timeoutSeconds) {
      close();
      current = newSegment(hb, hb.time);
    } else if (!current || current.instrumentId !== hb.instrumentId) {
      // Instrument change: the gap belongs to the heartbeat that ends it.
      close();
      current = newSegment(hb, prev.time);
      current.durationSeconds = gap;
      current.endedAt = hb.time;
    } else {
      current.durationSeconds += gap;
      current.endedAt = hb.time;
      current.confidenceSum += hb.confidence;
      current.heartbeatCount += 1;
      current.sources.add(hb.source);
    }
    prev = hb;
  }
  close();
  return segments;
}

function newSegment(hb: HeartbeatLike, startedAt: number): DerivedSegment {
  return {
    instrumentId: hb.instrumentId,
    startedAt,
    endedAt: hb.time,
    durationSeconds: 0,
    confidenceSum: hb.confidence,
    heartbeatCount: 1,
    sources: new Set([hb.source]),
  };
}

/** Total practised seconds for a set of heartbeats. */
export function totalDuration(heartbeats: readonly HeartbeatLike[], opts: DurationOptions): number {
  return deriveSegments(heartbeats, opts).reduce((s, x) => s + x.durationSeconds, 0);
}

/** Practised seconds per instrument (null key = unidentified). */
export function durationsByInstrument(
  heartbeats: readonly HeartbeatLike[],
  opts: DurationOptions,
): Map<InstrumentId | null, number> {
  const out = new Map<InstrumentId | null, number>();
  for (const s of deriveSegments(heartbeats, opts)) {
    out.set(s.instrumentId, (out.get(s.instrumentId) ?? 0) + s.durationSeconds);
  }
  return out;
}

/** Collapse a segment's detection sources into a single label. */
export function segmentSource(sources: Set<DetectionSource>): DetectionSource {
  if (sources.has("corrected")) return "corrected";
  if (sources.has("manual")) return "manual";
  if (sources.has("import") && sources.size === 1) return "import";
  return "auto";
}
