import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useApp } from "../app/AppContext";
import { addDays, dayKey, formatDuration, startOfDay } from "../core/time";
import type { SessionWithSegments } from "../core/types";
import { Empty, InstrumentSelect, PageHeader } from "../ui/components";
import { PlusIcon } from "../ui/icons";
import { ManualSessionModal, SessionDetail } from "../ui/SessionEditor";
import { SessionRow } from "../ui/SessionRow";

const RANGES = [
  { id: "7", label: "7 days", days: 7 },
  { id: "30", label: "30 days", days: 30 },
  { id: "90", label: "90 days", days: 90 },
  { id: "365", label: "Year", days: 365 },
  { id: "all", label: "All", days: 0 },
  { id: "custom", label: "Custom", days: -1 },
];
const PAGE = 50;

export default function History() {
  const { store, dataVersion } = useApp();
  const [params, setParams] = useSearchParams();
  const [range, setRange] = useState("30");
  const [from, setFrom] = useState(() => dayKey(addDays(Date.now() / 1000, -30)));
  const [to, setTo] = useState(() => dayKey(Date.now() / 1000));
  const [instrument, setInstrument] = useState<string | null>(null);
  const [rows, setRows] = useState<SessionWithSegments[]>([]);
  const [limit, setLimit] = useState(PAGE);
  const [adding, setAdding] = useState(false);
  const openId = params.get("session");

  const span = useMemo(() => {
    const now = Date.now() / 1000;
    if (range === "custom") {
      const f = new Date(from).getTime() / 1000;
      const t = new Date(to).getTime() / 1000;
      return { from: startOfDay(f + 43200), to: addDays(startOfDay(t + 43200), 1) };
    }
    const r = RANGES.find((x) => x.id === range)!;
    return r.days ? { from: addDays(startOfDay(now), -(r.days - 1)), to: undefined } : { from: undefined, to: undefined };
  }, [range, from, to]);

  useEffect(() => {
    let alive = true;
    void store
      .listSessions({ from: span.from, to: span.to, instrumentId: instrument ?? undefined, limit, includeActive: true })
      .then((r) => alive && setRows(r));
    return () => {
      alive = false;
    };
  }, [store, dataVersion, span, instrument, limit]);

  const groups = useMemo(() => {
    const m = new Map<string, SessionWithSegments[]>();
    for (const s of rows) {
      const k = dayKey(s.startedAt);
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.entries()];
  }, [rows]);
  const total = rows.reduce((a, s) => a + s.durationSeconds, 0);

  return (
    <div>
      <PageHeader eyebrow="History" title="Every session, every note">
        <button className="btn btn-primary" onClick={() => setAdding(true)}>
          <PlusIcon size={16} /> Add session
        </button>
      </PageHeader>

      <div className="card mb-4 flex flex-wrap items-center gap-2 p-3">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Date range">
          {RANGES.map((r) => (
            <button
              key={r.id}
              role="tab"
              aria-selected={range === r.id}
              onClick={() => setRange(r.id)}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${range === r.id ? "bg-[var(--text)] text-[var(--bg)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-2)]"}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        {range === "custom" && (
          <div className="flex items-center gap-2">
            <input className="input !w-auto !py-1.5" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <span className="text-xs">to</span>
            <input className="input !w-auto !py-1.5" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          </div>
        )}
        <div className="ml-auto w-full sm:w-52">
          <InstrumentSelect value={instrument} onChange={setInstrument} allowAny="All instruments" includeDisabled className="!py-1.5" />
        </div>
      </div>

      <div className="mb-3 px-1 text-sm text-[var(--text-dim)]">
        {rows.length} session{rows.length === 1 ? "" : "s"} · <b className="text-[var(--text)]">{formatDuration(total)}</b> practised
      </div>

      {groups.length === 0 ? (
        <Empty title="Nothing here yet">No sessions match these filters.</Empty>
      ) : (
        <div className="space-y-4">
          {groups.map(([k, list]) => (
            <section key={k} className="card p-2 sm:p-3">
              <div className="flex items-baseline justify-between px-3 pt-2">
                <div className="font-display text-lg font-semibold">
                  {new Date(list[0].startedAt * 1000).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                </div>
                <div className="num text-sm text-[var(--text-dim)]">{formatDuration(list.reduce((a, s) => a + s.durationSeconds, 0))}</div>
              </div>
              {list.map((s) => (
                <SessionRow key={s.id} s={s} onClick={() => setParams({ session: s.id })} />
              ))}
            </section>
          ))}
          {rows.length >= limit && (
            <div className="text-center">
              <button className="btn" onClick={() => setLimit((l) => l + PAGE)}>
                Load more
              </button>
            </div>
          )}
        </div>
      )}

      <SessionDetail sessionId={openId} onClose={() => setParams({})} />
      {adding && <ManualSessionModal open onClose={() => setAdding(false)} />}
    </div>
  );
}
