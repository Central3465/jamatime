import { heartbeatFieldsHash } from "../src/core/hash";
import type { DetectionSource, PracticeHeartbeat } from "../src/core/types";

let n = 0;
export function hb(
  time: number,
  instrumentId: string | null,
  opts: Partial<{ status: "playing" | "paused"; source: DetectionSource; confidence: number; sessionId: string }> = {},
): PracticeHeartbeat {
  const base = {
    userId: "local",
    sessionId: opts.sessionId ?? "s1",
    time,
    instrumentId,
    status: opts.status ?? "playing",
    source: opts.source ?? "auto",
  };
  return {
    ...base,
    id: `hb-${String(++n).padStart(6, "0")}`,
    confidence: opts.confidence ?? 0.8,
    detector: "test",
    device: "test",
    platform: "test",
    levelDb: -30,
    segmentHint: 0,
    fieldsHash: heartbeatFieldsHash(base),
    createdAt: time,
  };
}

/** Heartbeats every `step` seconds from `from` to `to` inclusive. */
export function run(from: number, to: number, instrumentId: string | null, step = 5): PracticeHeartbeat[] {
  const out: PracticeHeartbeat[] = [];
  for (let t = from; t <= to; t += step) out.push(hb(t, instrumentId));
  return out;
}
