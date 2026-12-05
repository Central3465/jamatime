// AudioWorklet that forwards mono PCM from the microphone to the main thread
// in ~100 ms chunks. Runs on the audio rendering thread; audio never leaves
// the device and is never written to storage.
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(Math.round(sampleRate / 10));
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const channels = input.length;
      const frames = input[0].length;
      for (let i = 0; i < frames; i++) {
        let v = 0;
        for (let c = 0; c < channels; c++) v += input[c][i];
        this.chunk[this.fill++] = v / channels;
        if (this.fill === this.chunk.length) {
          this.port.postMessage(this.chunk, [this.chunk.buffer]);
          this.chunk = new Float32Array(this.chunk.length);
          this.fill = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("jamtime-pcm-capture", PcmCaptureProcessor);
