import { deriveSegments, segmentSource, type DerivedSegment, type DurationOptions } from "./durations";
import { uuid } from "./ids";
import type { PracticeHeartbeat, SessionSegment, SessionSource } from "./types";

/**
 * Materialises a practice session (and its instrument segments) from the
 * session's heartbeats. Deterministic and idempotent: rebuilding twice from
 * the same heartbeats yields the same numbers, which is what makes crash
 * recovery and duplicate delivery safe.
 */
export interface SessionSummary {
  primaryInstrumentId: string | null;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  avgConfidence: number | null;
  source: SessionSource;
  segments: SessionSegment[];
}

export function summarizeSession(
  sessionId: string,
  heartbeats: readonly PracticeHeartbeat[],
  opts: DurationOptions,
): SessionSummary | null {
  const derived = absorbShortUnidentified(deriveSegments(heartbeats, opts));
  if (derived.length === 0) return null;

  const segments: SessionSegment[] = derived.map((d) => ({
    id: uuid(),
    sessionId,
    instrumentId: d.instrumentId,
    startedAt: d.startedAt,
    endedAt: d.endedAt,
    durationSeconds: round3(d.durationSeconds),
    avgConfidence: d.heartbeatCount ? round3(d.confidenceSum / d.heartbeatCount) : null,
    heartbeatCount: d.heartbeatCount,
    source: segmentSource(d.sources),
  }));

  return summarizeSegments(segments);
}

/** Session-level fields derived from (possibly user-edited) segments. */
export function summarizeSegments(segments: SessionSegment[]): SessionSummary {
  const byInstrument = new Map<string | null, number>();
  let confWeighted = 0;
  let confWeight = 0;
  for (const s of segments) {
    byInstrument.set(s.instrumentId, (byInstrument.get(s.instrumentId) ?? 0) + s.durationSeconds);
    if (s.avgConfidence != null) {
      confWeighted += s.avgConfidence * s.durationSeconds;
      confWeight += s.durationSeconds;
    }
  }
  let primary: string | null = null;
  let best = -1;
  for (const [id, secs] of byInstrument) {
    // Prefer an identified instrument over "unidentified" on ties.
    if (secs > best || (secs === best && primary === null && id !== null)) {
      best = secs;
      primary = id;
    }
  }
  const sources = new Set(segments.map((s) => s.source));
  const source: SessionSource =
    sources.size === 1 && sources.has("manual") && segments.every((s) => s.heartbeatCount === 0)
      ? "manual"
      : [...sources].every((s) => s === "auto" || s === "import")
        ? "auto"
        : "mixed";

  return {
    primaryInstrumentId: primary,
    startedAt: Math.min(...segments.map((s) => s.startedAt)),
    endedAt: Math.max(...segments.map((s) => s.endedAt)),
    durationSeconds: round3(segments.reduce((a, s) => a + s.durationSeconds, 0)),
    avgConfidence: confWeight > 0 ? round3(confWeighted / confWeight) : null,
    source,
    segments,
  };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** Unidentified stretches shorter than this are merged into an adjacent identified segment. */
export const ABSORB_UNIDENTIFIED_SECONDS = 10;

/**
 * The classifier often needs a second or two to commit to an instrument when
 * playing starts. Rather than showing "Unidentified · 2s" before every
 * segment, short unidentified stretches that touch an identified segment are
 * credited to it.
 */
export function absorbShortUnidentified(segments: DerivedSegment[]): DerivedSegment[] {
  const out = segments.map((s) => ({ ...s, sources: new Set(s.sources) }));
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    if (s.instrumentId !== null || s.durationSeconds >= ABSORB_UNIDENTIFIED_SECONDS) continue;
    const next = out[i + 1];
    const prev = out[i - 1];
    const target =
      next && next.instrumentId !== null && next.startedAt - s.endedAt < 1
        ? next
        : prev && prev.instrumentId !== null && s.startedAt - prev.endedAt < 1
          ? prev
          : null;
    if (!target) continue;
    target.startedAt = Math.min(target.startedAt, s.startedAt);
    target.endedAt = Math.max(target.endedAt, s.endedAt);
    target.durationSeconds += s.durationSeconds;
    out.splice(i, 1);
    i--;
  }
  return out;
}
