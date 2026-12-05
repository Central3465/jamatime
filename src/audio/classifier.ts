import type { LabelScores } from "./instrument-scoring";

/**
 * A pluggable on-device audio classifier. Implementations must never send
 * audio off the device. Future detectors (a fine-tuned instrument model, a
 * MIDI input, a smart-instrument integration) implement the same interface
 * or feed the tracker directly.
 */
export interface AudioClassifier {
  /** Stable identifier recorded on every heartbeat (`detector` column). */
  readonly id: string;
  /** Sample rate the model consumes; capture resamples to it. */
  readonly sampleRate: number;
  /** Samples per analysis window. */
  readonly windowSamples: number;
  load(): Promise<void>;
  /**
   * Classifies mono PCM at `sampleRate`. Returns one label→score map per model
   * window contained in the input (YAMNet: one per 0.975 s, hop 0.48 s).
   */
  classify(samples: Float32Array): LabelScores[];
  close(): void;
}
