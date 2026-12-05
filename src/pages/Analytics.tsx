import { useMemo, useState } from "react";
import { useApp } from "../app/AppContext";
import { useSegments } from "../app/useStats";
import { daySeries, hourOfDayProfile, monthSeries, streaks, totalsByInstrument, weekSeries } from "../core/stats";
import { addDays, formatDuration, formatHours, startOfDay } from "../core/time";
import { Heatmap, InstrumentBars, StackedBars } from "../ui/charts";
import { PageHeader, Stat } from "../ui/components";

type View = "daily" | "weekly" | "monthly";

export default function Analytics() {
  const { settings } = useApp();
  const { breakdown, segments } = useSegments();
  const [view, setView] = useState<View>("daily");
  const [showTable, setShowTable] = useState(false);
  const now = Date.now() / 1000;

  const data = useMemo(() => {
    const total = segments.reduce((a, s) => a + s.durationSeconds, 0);
    const st = streaks(breakdown, now, settings.streakMinMinutes * 60);
    const days30 = daySeries(breakdown, addDays(startOfDay(now), -29), 30);
    const last30 = days30.reduce((a, d) => a + d.total, 0);
    const prev30 = daySeries(breakdown, addDays(startOfDay(now), -59), 30).reduce((a, d) => a + d.total, 0);
    const activeDays = days30.filter((d) => d.total > 0).length;
    const heat = daySeries(breakdown, addDays(startOfDay(now), -364), 365);
    const weeks = weekSeries(breakdown, now, 12, settings.weekStart);
    const months = monthSeries(breakdown, now, 12);
    const hours = hourOfDayProfile(segments);
    const from30 = addDays(startOfDay(now), -29);
    const inst30 = totalsByInstrument(segments.filter((s) => s.endedAt >= from30));
    const instAll = totalsByInstrument(segments);
    return { total, st, days30, last30, prev30, activeDays, heat, weeks, months, hours, inst30, instAll };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breakdown, segments, settings.streakMinMinutes, settings.weekStart]);

  const trend = data.prev30 > 0 ? Math.round(((data.last30 - data.prev30) / data.prev30) * 100) : null;
  const bars =
    view === "daily"
      ? data.days30.map((d) => ({
          key: d.key,
          label: String(new Date(d.start * 1000).getDate()),
          title: new Date(d.start * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
          stacks: [...d.byInstrument.entries()].map(([id, value]) => ({ id, value })),
        }))
      : (view === "weekly" ? data.weeks : data.months).map((b) => ({
          key: String(b.start),
          label: b.label,
          title: view === "weekly" ? `Week of ${new Date(b.start * 1000).toLocaleDateString()}` : new Date(b.start * 1000).toLocaleDateString(undefined, { month: "long", year: "numeric" }),
          stacks: [{ id: "__total", value: b.total }],
        }));
  const peakHour = data.hours.indexOf(Math.max(...data.hours));

  return (
    <div>
      <PageHeader eyebrow="Analytics" title="Your practice, in numbers" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Total invested" value={formatHours(data.total)} accent hint={`${segments.length ? formatDuration(data.total) : "no sessions yet"}`} />
        <Stat label="Last 30 days" value={formatDuration(data.last30)} hint={trend === null ? "—" : `${trend >= 0 ? "▲" : "▼"} ${Math.abs(trend)}% vs previous 30 days`} />
        <Stat label="Current streak" value={plural(data.st.current, "day")} hint={`longest ${plural(data.st.longest, "day")}`} />
        <Stat label="Active days" value={`${data.activeDays}/30`} hint={data.activeDays ? `avg ${formatDuration(data.last30 / data.activeDays)} per active day` : undefined} />
      </div>

      <section className="card mt-4 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="font-display text-xl font-semibold">Practice over time</div>
          <div className="flex gap-1">
            {(["daily", "weekly", "monthly"] as View[]).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                aria-pressed={view === v}
                className={`rounded-full px-3 py-1.5 text-xs font-bold capitalize ${view === v ? "bg-[var(--text)] text-[var(--bg)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-2)]"}`}
              >
                {v}
              </button>
            ))}
            <button className="rounded-full px-3 py-1.5 text-xs font-bold text-[var(--text-dim)] hover:bg-[var(--surface-2)]" onClick={() => setShowTable((x) => !x)}>
              {showTable ? "Chart" : "Table"}
            </button>
          </div>
        </div>
        {showTable ? (
          <div className="max-h-72 overflow-y-auto text-sm">
            <table className="w-full">
              <tbody>
                {bars.map((b) => (
                  <tr key={b.key} className="border-b border-[var(--line)]">
                    <td className="py-1.5">{b.title}</td>
                    <td className="num py-1.5 text-right">{formatDuration(b.stacks.reduce((a, s) => a + s.value, 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <StackedBars data={bars} height={220} labelEvery={view === "daily" ? 3 : 1} />
        )}
      </section>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <div className="mb-1 font-display text-xl font-semibold">By instrument</div>
          <div className="mb-4 text-xs text-[var(--text-dim)]">Last 30 days</div>
          <InstrumentBars totals={data.inst30} />
          <div className="staff my-5" />
          <div className="mb-3 text-xs text-[var(--text-dim)]">All time</div>
          <InstrumentBars totals={data.instAll} />
        </section>
        <section className="card p-5">
          <div className="mb-1 font-display text-xl font-semibold">When you practise</div>
          <div className="mb-4 text-xs text-[var(--text-dim)]">{data.total > 0 ? `Most often around ${String(peakHour).padStart(2, "0")}:00` : "All time, by hour of day"}</div>
          <StackedBars
            height={180}
            labelEvery={3}
            data={data.hours.map((v, h) => ({ key: String(h), label: String(h).padStart(2, "0"), title: `${String(h).padStart(2, "0")}:00–${String(h + 1).padStart(2, "0")}:00`, stacks: [{ id: "__total", value: v }] }))}
          />
        </section>
      </div>

      <section className="card mt-4 p-5">
        <div className="mb-4 font-display text-xl font-semibold">The last year</div>
        <Heatmap days={data.heat} />
      </section>
    </div>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
