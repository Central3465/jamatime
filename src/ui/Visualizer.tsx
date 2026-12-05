import { useEffect, useRef } from "react";
import { useApp } from "../app/AppContext";

/**
 * Circular spectrum ring around the instrument glyph. Reads the analyser's
 * frequency bins every animation frame — purely visual, nothing is stored.
 */
export function RingVisualizer({ size = 300, color, active }: { size?: number; color: string; active: boolean }) {
  const { live } = useApp();
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    let raf = 0;
    const bins = new Uint8Array(1024);
    const BARS = 96;
    const smooth = new Float32Array(BARS);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const analyser = live.analyser;
      ctx.clearRect(0, 0, size, size);
      const cx = size / 2;
      const cy = size / 2;
      const inner = size * 0.3;
      const maxLen = size * 0.17;
      if (analyser) analyser.getByteFrequencyData(bins);
      for (let i = 0; i < BARS; i++) {
        // log-ish frequency mapping, mirrored for symmetry
        const k = i < BARS / 2 ? i : BARS - 1 - i;
        const bin = Math.floor(Math.pow(k / (BARS / 2), 1.8) * 300) + 2;
        const v = analyser ? bins[bin] / 255 : 0;
        smooth[i] = smooth[i] * 0.7 + v * 0.3;
        const a = (i / BARS) * Math.PI * 2 - Math.PI / 2;
        const len = 3 + smooth[i] * maxLen;
        ctx.strokeStyle = color;
        ctx.globalAlpha = active ? 0.35 + smooth[i] * 0.65 : 0.25;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
        ctx.lineTo(cx + Math.cos(a) * (inner + len), cy + Math.sin(a) * (inner + len));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [live, size, color, active]);

  return <canvas ref={ref} style={{ width: size, height: size }} aria-hidden="true" />;
}

/** Input level vs the adaptive activity threshold. */
export function LevelMeter({ levelDb, thresholdDb, floorDb }: { levelDb: number; thresholdDb: number; floorDb: number }) {
  const pos = (db: number) => `${Math.max(0, Math.min(100, ((db + 90) / 90) * 100))}%`;
  return (
    <div>
      <div className="relative h-2.5 rounded-full bg-[var(--surface-2)]">
        <div
          className="absolute left-0 top-0 h-full rounded-full transition-[width] duration-150"
          style={{ width: pos(levelDb), background: levelDb >= thresholdDb ? "var(--accent)" : "var(--text-dim)" }}
        />
        <div className="absolute -top-1 h-[18px] w-[2px] bg-[var(--text)]" style={{ left: pos(thresholdDb) }} title="Activity threshold" />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-[var(--text-dim)]">
        <span>input {levelDb.toFixed(0)} dB</span>
        <span>room noise {floorDb.toFixed(0)} dB · threshold {thresholdDb.toFixed(0)} dB</span>
      </div>
    </div>
  );
}
