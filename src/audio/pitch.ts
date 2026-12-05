/**
 * Monophonic pitch estimate (YIN, de Cheveigné & Kawahara 2002) used as a
 * physical-range prior: a violin cannot sound below G3 (196 Hz), a flute
 * below B3, etc. Polyphonic or noisy input yields low confidence and is
 * ignored by the engine.
 */
export interface PitchEstimate {
  hz: number;
  /** 1 − aperiodicity at the chosen lag (0..1). */
  confidence: number;
}

export function estimatePitch(
  samples: Float32Array,
  sampleRate: number,
  minHz = 50,
  maxHz = 1500,
  frameSize = 2048,
): PitchEstimate | null {
  const n = Math.min(frameSize, samples.length);
  if (n < 256) return null;
  const x = samples.subarray(samples.length - n);
  const maxLag = Math.min(Math.floor(sampleRate / minHz), Math.floor(n / 2));
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const W = n - maxLag;
  const d = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) {
      const diff = x[i] - x[i + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }
  // Cumulative mean normalised difference.
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    running += d[tau];
    cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
  }
  const THRESH = 0.15;
  let tau = -1;
  for (let t = minLag; t <= maxLag; t++) {
    if (cmnd[t] < THRESH) {
      while (t + 1 <= maxLag && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    // No dip under the threshold: take the global minimum but report low confidence.
    let best = minLag;
    for (let t = minLag; t <= maxLag; t++) if (cmnd[t] < cmnd[best]) best = t;
    tau = best;
  }
  // Parabolic interpolation for sub-sample accuracy.
  let betterTau = tau;
  if (tau > 1 && tau < maxLag) {
    const s0 = cmnd[tau - 1];
    const s1 = cmnd[tau];
    const s2 = cmnd[tau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (denom !== 0) betterTau = tau + (s2 - s0) / denom;
  }
  return { hz: sampleRate / betterTau, confidence: Math.max(0, Math.min(1, 1 - cmnd[tau])) };
}
