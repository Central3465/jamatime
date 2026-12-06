import { createContext, useContext, useState, type ReactNode } from "react";
import { useApp } from "../app/AppContext";
import { formatDuration } from "../core/time";

/**
 * Hand-built SVG/HTML charts: thin marks with rounded data ends, recessive
 * axes, hover tooltips, legends for multi-series, and text in text inks.
 */

/**
 * Charts name and colour instruments from the local catalogue. A profile of
 * another musician wraps its charts in this provider so their custom
 * instruments show with their own names and colours.
 */
export interface InstrumentLookup {
  instrumentName: (id: string | null) => string;
  instrumentColor: (id: string | null) => string;
}
export const InstrumentLookupContext = createContext<InstrumentLookup | null>(null);
function useLookup(): InstrumentLookup {
  const app = useApp();
  return useContext(InstrumentLookupContext) ?? app;
}

function Tooltip({ x, y, children }: { x: number | string; y: number; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs shadow-xl"
      style={{ left: x, top: y - 8 }}
    >
      {children}
    </div>
  );
}

export function Legend({ ids }: { ids: (string | null)[] }) {
  const { instrumentName, instrumentColor } = useLookup();
  if (ids.length < 2) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-dim)]">
      {ids.map((id) => (
        <span key={id ?? "null"} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: instrumentColor(id) }} />
          {instrumentName(id)}
        </span>
      ))}
    </div>
  );
}

export interface BarDatum {
  key: string;
  label: string;
  /** Long label for the tooltip. */
  title?: string;
  stacks: { id: string | null; value: number }[];
  highlight?: boolean;
}

/** Vertical stacked bars (seconds), coloured by instrument. */
export function StackedBars({ data, height = 180, labelEvery = 1, goalLine }: { data: BarDatum[]; height?: number; labelEvery?: number; goalLine?: number }) {
  const { instrumentColor, instrumentName } = useLookup();
  const [hover, setHover] = useState<number | null>(null);
  const totals = data.map((d) => d.stacks.reduce((a, s) => a + s.value, 0));
  const max = Math.max(goalLine ?? 0, ...totals, 60);
  const ids = [...new Set(data.flatMap((d) => d.stacks.filter((s) => s.value > 0).map((s) => s.id)))];
  const chartH = height - 22;
  const ticks = niceTicks(max);
  return (
    <div>
      <div className="relative" style={{ height }} onMouseLeave={() => setHover(null)}>
        {/* recessive grid */}
        {ticks.map((t) => (
          <div key={t} className="absolute left-8 right-0 border-t border-[var(--line)]" style={{ top: chartH - (t / max) * chartH }}>
            <span className="absolute -left-8 -top-2 w-7 text-right text-[10px] text-[var(--text-dim)]">{shortHours(t)}</span>
          </div>
        ))}
        {goalLine != null && goalLine > 0 && (
          <div className="absolute left-8 right-0 border-t-2 border-dashed border-[var(--accent)]/60" style={{ top: chartH - (goalLine / max) * chartH }}>
            <span className="absolute right-0 -top-4 text-[10px] font-semibold text-[var(--text-dim)]">goal</span>
          </div>
        )}
        <div className="absolute bottom-[22px] left-8 right-0 top-0 flex items-end gap-[2px]">
          {data.map((d, i) => (
            <div
              key={d.key}
              className="relative flex h-full flex-1 flex-col justify-end"
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              tabIndex={0}
              aria-label={`${d.title ?? d.label}: ${formatDuration(totals[i])}`}
            >
              <div
                className={`mx-auto flex w-full max-w-[34px] flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px] transition-opacity ${hover !== null && hover !== i ? "opacity-60" : ""}`}
                style={{ height: `${(totals[i] / max) * 100}%` }}
              >
                {d.stacks
                  .filter((s) => s.value > 0)
                  .map((s) => (
                    <div key={s.id ?? "null"} style={{ flexGrow: s.value, background: instrumentColor(s.id), minHeight: 2 }} />
                  ))}
              </div>
              {totals[i] === 0 && <div className="mx-auto h-[3px] w-full max-w-[34px] rounded-full bg-[var(--surface-2)]" />}
            </div>
          ))}
        </div>
        <div className="absolute bottom-0 left-8 right-0 flex gap-[2px]">
          {data.map((d, i) => (
            <div key={d.key} className={`flex-1 truncate text-center text-[10px] ${d.highlight ? "font-bold text-[var(--text)]" : "text-[var(--text-dim)]"}`}>
              {i % labelEvery === 0 ? d.label : ""}
            </div>
          ))}
        </div>
        {hover !== null && data[hover] && (
          <Tooltip x={`calc(32px + (100% - 32px) * ${(hover + 0.5) / data.length})`} y={chartH - (totals[hover] / max) * chartH}>
            <div className="font-semibold">{data[hover].title ?? data[hover].label}</div>
            <div className="num">{formatDuration(totals[hover])}</div>
            {data[hover].stacks
              .filter((s) => s.value > 0)
              .sort((a, b) => b.value - a.value)
              .map((s) => (
                <div key={s.id ?? "null"} className="mt-0.5 flex items-center gap-1.5 text-[var(--text-dim)]">
                  <span className="h-2 w-2 rounded-sm" style={{ background: instrumentColor(s.id) }} />
                  {instrumentName(s.id)} · {formatDuration(s.value)}
                </div>
              ))}
          </Tooltip>
        )}
      </div>
      <Legend ids={ids} />
    </div>
  );
}

function shortHours(seconds: number): string {
  if (seconds === 0) return "0";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  const h = seconds / 3600;
  return `${Number.isInteger(h) ? h : h.toFixed(1)}h`;
}

function niceTicks(max: number): number[] {
  const steps = [300, 600, 900, 1800, 3600, 7200, 10800, 18000, 36000, 72000, 180000];
  const step = steps.find((s) => max / s <= 4) ?? steps[steps.length - 1];
  const out: number[] = [];
  for (let t = 0; t <= max; t += step) out.push(t);
  return out;
}

/** Ranked horizontal bars: practice time per instrument (part-to-whole). */
export function InstrumentBars({ totals }: { totals: Map<string | null, number> }) {
  const { instrumentName, instrumentColor } = useLookup();
  const rows = [...totals.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const sum = rows.reduce((a, [, v]) => a + v, 0);
  const max = rows[0]?.[1] ?? 1;
  if (!rows.length) return <div className="text-sm text-[var(--text-dim)]">No practice in this range yet.</div>;
  return (
    <div className="space-y-3">
      {rows.map(([id, v]) => (
        <div key={id ?? "null"} title={`${instrumentName(id)}: ${formatDuration(v)}`}>
          <div className="mb-1 flex items-baseline justify-between text-sm">
            <span className="font-semibold">{instrumentName(id)}</span>
            <span className="num text-[var(--text-dim)]">
              {formatDuration(v)} · {Math.round((v / sum) * 100)}%
            </span>
          </div>
          <div className="h-2.5 rounded-full bg-[var(--surface-2)]">
            <div className="h-full rounded-full" style={{ width: `${(v / max) * 100}%`, background: instrumentColor(id) }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Calendar heatmap (sequential: one hue, light → dark by practice time). */
export function Heatmap({ days, cell = 12 }: { days: { key: string; start: number; total: number }[]; cell?: number }) {
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  if (!days.length) return null;
  const firstDow = (new Date(days[0].start * 1000).getDay() + 6) % 7; // Monday-first rows
  const max = Math.max(...days.map((d) => d.total), 1);
  const level = (t: number) => (t <= 0 ? 0 : Math.min(4, 1 + Math.floor((t / max) * 3.999)));
  const fills = ["var(--surface-2)", "color-mix(in oklab, var(--accent) 30%, var(--surface))", "color-mix(in oklab, var(--accent) 55%, var(--surface))", "color-mix(in oklab, var(--accent) 80%, var(--surface))", "var(--accent)"];
  const gap = 3;
  const cols = Math.ceil((days.length + firstDow) / 7);
  const w = cols * (cell + gap);
  const h = 7 * (cell + gap);
  return (
    <div className="relative overflow-x-auto" onMouseLeave={() => setHover(null)}>
      <svg width={w} height={h} role="img" aria-label="Daily practice heatmap">
        {days.map((d, i) => {
          const idx = i + firstDow;
          const x = Math.floor(idx / 7) * (cell + gap);
          const y = (idx % 7) * (cell + gap);
          return (
            <rect
              key={d.key}
              x={x}
              y={y}
              width={cell}
              height={cell}
              rx={3}
              fill={fills[level(d.total)]}
              onMouseEnter={() => setHover({ i, x: x + cell / 2, y })}
            />
          );
        })}
      </svg>
      {hover && (
        <Tooltip x={hover.x} y={hover.y}>
          <div className="font-semibold">{new Date(days[hover.i].start * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</div>
          <div className="num">{days[hover.i].total > 0 ? formatDuration(days[hover.i].total) : "No practice"}</div>
        </Tooltip>
      )}
      <div className="mt-2 flex items-center gap-1 text-[10px] text-[var(--text-dim)]">
        less
        {fills.map((f, i) => (
          <span key={i} className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: f }} />
        ))}
        more
      </div>
    </div>
  );
}
