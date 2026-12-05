import { useApp } from "../app/AppContext";
import { formatDuration } from "../core/time";
import type { SessionWithSegments } from "../core/types";
import { InstrumentBadge, SegmentTimeline } from "./components";

export function SessionRow({ s, onClick }: { s: SessionWithSegments; onClick?: () => void }) {
  const { instrumentName } = useApp();
  const instruments = [...new Set(s.segments.map((g) => g.instrumentId))];
  const start = new Date(s.startedAt * 1000);
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-2xl p-3 text-left transition-colors hover:bg-[var(--surface-2)]"
    >
      <InstrumentBadge id={s.primaryInstrumentId} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <div className="truncate font-semibold">
            {instruments.length ? instruments.map((i) => instrumentName(i)).join(" · ") : "—"}
            {s.status === "active" && (
              <span className="ml-2 rounded-full bg-[var(--live)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">live</span>
            )}
          </div>
          <div className="num shrink-0 font-display text-lg font-semibold">{formatDuration(s.durationSeconds)}</div>
        </div>
        <div className="mt-1 flex items-center gap-3">
          <div className="shrink-0 text-xs text-[var(--text-dim)]">
            {start.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} ·{" "}
            {start.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
            {s.source !== "auto" && <span className="ml-1">· {s.source === "manual" ? "added manually" : "edited"}</span>}
          </div>
          <div className="min-w-0 flex-1">
            <SegmentTimeline segments={s.segments} height={6} />
          </div>
        </div>
      </div>
    </button>
  );
}
