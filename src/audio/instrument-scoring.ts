import { labelWeightsFor, MUSIC_LABELS, RECORDED_MUSIC_LABELS, SPEECH_LABELS } from "../core/instruments";
import type { Instrument } from "../core/types";

/** One model output: label → probability (YAMNet scores are independent sigmoids, 0..1). */
export type LabelScores = Map<string, number>;

export interface InstrumentEvidence {
  /** Evidence per instrument id (0..1). */
  scores: Map<string, number>;
  /** "Music" / "Musical instrument" probability. */
  music: number;
  speech: number;
  /** Strongest genre/ensemble/vocal label — hints at recorded music. */
  recorded: number;
  /** Top model labels for transparency/debugging. */
  topLabels: { label: string; score: number }[];
}

const maxOf = (scores: LabelScores, labels: readonly string[]) =>
  labels.reduce((m, l) => Math.max(m, scores.get(l) ?? 0), 0);

/**
 * Turns raw AudioSet label probabilities into per-instrument evidence: each
 * instrument takes its strongest weighted label. Only the given instruments
 * are scored, so disabled instruments can never be detected.
 */
export function scoreInstruments(scores: LabelScores, instruments: readonly Pick<Instrument, "id" | "modelLabels">[]): InstrumentEvidence {
  const out = new Map<string, number>();
  for (const inst of instruments) {
    let best = 0;
    for (const { label, weight } of labelWeightsFor(inst)) best = Math.max(best, (scores.get(label) ?? 0) * weight);
    out.set(inst.id, best);
  }
  const topLabels = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, score]) => ({ label, score }));
  return {
    scores: out,
    music: maxOf(scores, MUSIC_LABELS),
    speech: maxOf(scores, SPEECH_LABELS),
    recorded: maxOf(scores, RECORDED_MUSIC_LABELS),
    topLabels,
  };
}

/** Averages several frames (e.g. the per-window outputs of one classify() call). */
export function averageLabelScores(frames: readonly LabelScores[]): LabelScores {
  const out: LabelScores = new Map();
  if (frames.length === 0) return out;
  for (const f of frames) for (const [k, v] of f) out.set(k, (out.get(k) ?? 0) + v);
  for (const [k, v] of out) out.set(k, v / frames.length);
  return out;
}

export function rankInstruments(e: InstrumentEvidence): { id: string; score: number }[] {
  return [...e.scores.entries()].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}
