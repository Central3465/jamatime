import { AudioClassifier as MPAudioClassifier, FilesetResolver } from "@mediapipe/tasks-audio";
import type { AudioClassifier } from "./classifier";
import type { LabelScores } from "./instrument-scoring";

/**
 * YAMNet (Google, Apache-2.0) via MediaPipe Tasks Audio.
 *
 * YAMNet is a MobileNet-v1 network trained on AudioSet that scores 521 sound
 * classes — including Flute, Piano, "Violin, fiddle", Guitar, "Drum kit",
 * Saxophone, Trumpet and Cello — for each 0.975 s window of 16 kHz audio.
 * The model file (4 MB) and the WASM runtime are served from the app itself,
 * so inference is entirely on-device and works offline.
 *
 * Why MediaPipe rather than TF.js/ONNX: it is Google's maintained
 * distribution of YAMNet for the web (TFLite + XNNPACK in WASM), the model is
 * published by Google, and it runs in every webview JamTime targets
 * (Chromium, WebKit/WKWebView, Android WebView).
 */
export const YAMNET_SAMPLE_RATE = 16000;
export const YAMNET_WINDOW = 15600; // 0.975 s

export interface YamnetOptions {
  /** Base URL where public/ assets are served. */
  baseUrl?: string;
  modelPath?: string;
  wasmPath?: string;
}

export class YamnetClassifier implements AudioClassifier {
  readonly id = "yamnet-mediapipe/1";
  readonly sampleRate = YAMNET_SAMPLE_RATE;
  readonly windowSamples = YAMNET_WINDOW;
  private classifier: MPAudioClassifier | null = null;
  private loading: Promise<void> | null = null;

  constructor(private readonly opts: YamnetOptions = {}) {}

  load(): Promise<void> {
    this.loading ??= (async () => {
      const base = this.opts.baseUrl ?? "/";
      const fileset = await FilesetResolver.forAudioTasks(this.opts.wasmPath ?? `${base}mediapipe/wasm`);
      this.classifier = await MPAudioClassifier.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: this.opts.modelPath ?? `${base}models/yamnet.tflite` },
        // Return every class: instrument evidence needs scores well below the top 5.
        maxResults: -1,
        scoreThreshold: 0,
      });
      this.classifier.setDefaultSampleRate(YAMNET_SAMPLE_RATE);
    })();
    return this.loading;
  }

  get ready(): boolean {
    return this.classifier !== null;
  }

  classify(samples: Float32Array): LabelScores[] {
    if (!this.classifier) throw new Error("YAMNet classifier is not loaded");
    const results = this.classifier.classify(samples, YAMNET_SAMPLE_RATE);
    return results.map((r) => {
      const m: LabelScores = new Map();
      for (const c of r.classifications[0]?.categories ?? []) m.set(c.categoryName || c.displayName, c.score);
      return m;
    });
  }

  close() {
    this.classifier?.close();
    this.classifier = null;
    this.loading = null;
  }
}
