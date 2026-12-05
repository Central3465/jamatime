/**
 * Adaptive sound-activity detector.
 *
 * Keeps a running estimate of the room's noise floor (dBFS) and reports
 * activity when the input rises a sensitivity-dependent margin above it.
 * The floor falls quickly (a quieter room is learnt at once) but rises
 * slowly and only while the classifier says the sound is *not* music, so a
 * long sustained note can't raise the floor and mute itself, while a fan
 * switched on mid-session is eventually absorbed.
 */
export interface ActivityResult {
  active: boolean;
  levelDb: number;
  noiseFloorDb: number;
  thresholdDb: number;
}

export interface ActivityOptions {
  /** 0..1; higher = triggers on quieter sound. */
  sensitivity: number;
}

export const SILENCE_DB = -100;

export function rmsDb(samples: Float32Array, from = 0, to = samples.length): number {
  let sum = 0;
  const n = Math.max(1, to - from);
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / n);
  return rms > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(rms)) : SILENCE_DB;
}

export class ActivityDetector {
  private floor: number | null = null;
  sensitivity: number;

  constructor(opts: ActivityOptions) {
    this.sensitivity = opts.sensitivity;
  }

  /** Margin above the noise floor needed to count as activity: 18 dB (sens 0) … 6 dB (sens 1). */
  get marginDb(): number {
    return 18 - 12 * clamp01(this.sensitivity);
  }

  /** Absolute minimum level regardless of the floor: −45 dBFS (sens 0) … −70 dBFS (sens 1). */
  get absoluteGateDb(): number {
    return -45 - 25 * clamp01(this.sensitivity);
  }

  /**
   * @param levelDb level of the latest audio hop
   * @param allowRise whether the floor may adapt upward (pass `false` while music is heard)
   * @param dt seconds since the previous call
   */
  process(levelDb: number, allowRise: boolean, dt = 0.5): ActivityResult {
    if (this.floor === null) this.floor = Math.min(levelDb, -50);
    if (levelDb < this.floor) {
      // Fast fall: time constant ≈ 1 s.
      this.floor += (levelDb - this.floor) * Math.min(1, dt / 1);
    } else if (allowRise) {
      // Slow rise: time constant ≈ 20 s.
      this.floor += (levelDb - this.floor) * Math.min(1, dt / 20);
    }
    this.floor = Math.max(this.floor, -95);
    const thresholdDb = Math.max(this.floor + this.marginDb, this.absoluteGateDb);
    return { active: levelDb >= thresholdDb, levelDb, noiseFloorDb: this.floor, thresholdDb };
  }

  reset() {
    this.floor = null;
  }
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
