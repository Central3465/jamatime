/**
 * Streaming mono resampler: windowed-sinc low-pass (anti-aliasing) followed
 * by linear interpolation at the output rate. Good enough for a classifier
 * that works on 64-band log-mel features up to 7.5 kHz.
 */
export class StreamingResampler {
  private readonly ratio: number;
  private readonly taps: Float32Array;
  private history: Float32Array;
  private pos = 0; // fractional read position into the filtered stream, relative to `filteredTail`
  private filteredTail = new Float32Array(0);

  constructor(
    readonly inRate: number,
    readonly outRate: number,
  ) {
    this.ratio = inRate / outRate;
    const n = 63;
    const cutoff = Math.min(0.5, (0.45 * outRate) / inRate); // normalised (cycles/sample)
    const taps = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const m = i - (n - 1) / 2;
      const sinc = m === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * m) / (Math.PI * m);
      const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1));
      taps[i] = sinc * w;
      sum += taps[i];
    }
    for (let i = 0; i < n; i++) taps[i] /= sum;
    this.taps = taps;
    this.history = new Float32Array(n - 1);
  }

  process(input: Float32Array): Float32Array {
    if (this.inRate === this.outRate) return input.slice();
    // FIR low-pass over [history | input].
    const n = this.taps.length;
    const buf = new Float32Array(this.history.length + input.length);
    buf.set(this.history);
    buf.set(input, this.history.length);
    const filtered = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      let acc = 0;
      for (let k = 0; k < n; k++) acc += buf[i + k] * this.taps[k];
      filtered[i] = acc;
    }
    this.history = buf.slice(buf.length - (n - 1));

    // Linear interpolation over [filteredTail | filtered].
    const stream = new Float32Array(this.filteredTail.length + filtered.length);
    stream.set(this.filteredTail);
    stream.set(filtered, this.filteredTail.length);
    const out: number[] = [];
    while (this.pos + 1 < stream.length) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      out.push(stream[i] * (1 - f) + stream[i + 1] * f);
      this.pos += this.ratio;
    }
    const keepFrom = Math.floor(this.pos);
    this.filteredTail = stream.slice(keepFrom);
    this.pos -= keepFrom;
    return Float32Array.from(out);
  }
}
