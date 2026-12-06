import { useEffect, type ReactNode } from "react";
import { useApp } from "../app/AppContext";
import { formatDuration } from "../core/time";
import type { SessionSegment } from "../core/types";
import { InstrumentGlyph, XIcon } from "./icons";

export function PageHeader({ eyebrow, title, children }: { eyebrow?: string; title: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && <div className="label mb-1">{eyebrow}</div>}
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

export function Stat({ label, value, hint, accent }: { label: string; value: ReactNode; hint?: ReactNode; accent?: boolean }) {
  return (
    <div className="card p-4 sm:p-5">
      <div className="label">{label}</div>
      <div className={`num mt-2 font-display text-3xl font-semibold tracking-tight ${accent ? "text-[var(--accent)]" : ""}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-[var(--text-dim)]">{hint}</div>}
    </div>
  );
}

export function InstrumentBadge({ id, size = 36, ring = false }: { id: string | null; size?: number; ring?: boolean }) {
  const { instrumentColor, instruments } = useApp();
  const color = instrumentColor(id);
  const family = instruments.find((i) => i.id === id)?.family;
  return (
    <span
      className="inline-grid shrink-0 place-items-center rounded-full"
      style={{
        width: size,
        height: size,
        background: `color-mix(in oklab, ${color} 22%, transparent)`,
        color,
        boxShadow: ring ? `0 0 0 2px ${color}` : undefined,
      }}
    >
      <InstrumentGlyph id={id} family={family} size={Math.round(size * 0.58)} />
    </span>
  );
}

export function InstrumentChip({ id }: { id: string | null }) {
  const { instrumentName, instrumentColor } = useApp();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-2 py-0.5 text-xs font-semibold">
      <span className="h-2 w-2 rounded-full" style={{ background: instrumentColor(id) }} />
      {instrumentName(id)}
    </span>
  );
}

/** Proportional horizontal timeline of a session's segments (gaps = pauses). */
export function SegmentTimeline({ segments, height = 10 }: { segments: SessionSegment[]; height?: number }) {
  const { instrumentColor, instrumentName } = useApp();
  if (!segments.length) return <div className="rounded-full bg-[var(--surface-2)]" style={{ height }} />;
  const start = Math.min(...segments.map((s) => s.startedAt));
  const end = Math.max(...segments.map((s) => s.endedAt));
  const span = Math.max(1, end - start);
  return (
    <div className="relative w-full overflow-hidden rounded-full bg-[var(--surface-2)]" style={{ height }}>
      {segments.map((s) => (
        <div
          key={s.id}
          title={`${instrumentName(s.instrumentId)} · ${formatDuration(s.durationSeconds, { seconds: true })}`}
          className="absolute top-0 h-full"
          style={{
            left: `${((s.startedAt - start) / span) * 100}%`,
            width: `${Math.max(0.6, ((s.endedAt - s.startedAt) / span) * 100)}%`,
            background: instrumentColor(s.instrumentId),
          }}
        />
      ))}
    </div>
  );
}

export function ProgressRing({ ratio, size = 64, stroke = 7, color, children }: { ratio: number; size?: number; stroke?: number; color?: string; children?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, ratio));
  return (
    <div className="relative inline-grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--surface-2)" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color ?? "var(--accent)"}
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - v)}
          strokeLinecap="round"
          style={{ transition: "stroke-dashoffset .6s ease" }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-xs font-bold">{children}</div>
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`card max-h-[92vh] w-full overflow-y-auto rounded-b-none p-5 shadow-2xl sm:rounded-b-[1.25rem] ${wide ? "sm:max-w-3xl" : "sm:max-w-lg"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 className="font-display text-xl font-semibold">{title}</h2>
          <button className="btn btn-ghost !p-2" onClick={onClose} aria-label="Close">
            <XIcon size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Toaster() {
  const { toasts } = useApp();
  return (
    <div className="pointer-events-none fixed bottom-24 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2 lg:bottom-6">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto rounded-full px-4 py-2 text-sm font-semibold shadow-lg ${
            t.kind === "error" ? "bg-[var(--live)] text-white" : t.kind === "success" ? "bg-[var(--color-teal)] text-[var(--color-ink-900)]" : "bg-[var(--text)] text-[var(--bg)]"
          }`}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-[var(--line)] p-8 text-center">
      <div className="font-display text-lg">{title}</div>
      {children && <div className="mt-2 text-sm text-[var(--text-dim)]">{children}</div>}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-semibold">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-[var(--text-dim)]">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, hint, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: ReactNode; ariaLabel?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2">
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-[var(--text-dim)]">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label || ariaLabel}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? "bg-[var(--accent)]" : "bg-[var(--surface-2)] ring-1 ring-[var(--line)]"}`}
      >
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`} />
      </button>
    </label>
  );
}

export function InstrumentSelect({
  value,
  onChange,
  allowAny,
  allowUnknown,
  className,
  includeDisabled,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  allowAny?: string;
  allowUnknown?: boolean;
  className?: string;
  includeDisabled?: boolean;
}) {
  const { instruments } = useApp();
  return (
    <select
      className={`input ${className ?? ""}`}
      value={value ?? (allowAny ? "__any" : "__null")}
      onChange={(e) => onChange(e.target.value === "__any" || e.target.value === "__null" ? null : e.target.value)}
    >
      {allowAny && <option value="__any">{allowAny}</option>}
      {allowUnknown && <option value="__null">Unidentified</option>}
      {instruments
        .filter((i) => includeDisabled || i.enabled || i.id === value)
        .map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
    </select>
  );
}

/** Initials avatar; colour comes from the musician's main instrument. */
export function Avatar({ name, color, size = 40 }: { name: string; color?: string; size?: number }) {
  const initials =
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "?";
  const c = color ?? "var(--accent)";
  return (
    <span
      className="inline-grid shrink-0 place-items-center rounded-full font-display font-semibold"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `color-mix(in oklab, ${c} 26%, var(--surface))`, color: "var(--text)", boxShadow: `inset 0 0 0 2px color-mix(in oklab, ${c} 70%, transparent)` }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

/** Pill selector used for periods/filters. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex gap-1" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-full px-3 py-1.5 text-xs font-bold ${value === o.value ? "bg-[var(--text)] text-[var(--bg)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-2)]"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Relative time like "3 min ago" / "2 days ago". */
export function timeAgo(ts: number | null, now = Date.now() / 1000): string {
  if (ts == null) return "never";
  const d = Math.max(0, now - ts);
  if (d < 45) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  const days = Math.round(d / 86400);
  return days < 60 ? `${days} day${days === 1 ? "" : "s"} ago` : new Date(ts * 1000).toLocaleDateString();
}
