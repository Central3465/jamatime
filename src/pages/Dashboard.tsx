import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useApp } from "../app/AppContext";
import { useRecentSessions, useSegments } from "../app/useStats";
import { daySeries, streaks, sumRange } from "../core/stats";
import { addDays, dayKey, formatDuration, formatHours, startOfDay, startOfWeek } from "../core/time";
import { StackedBars } from "../ui/charts";
import { Empty, Stat } from "../ui/components";
import { GoalsList, GoalsModal } from "../ui/Goals";
import { FlameIcon, TargetIcon } from "../ui/icons";
import { LiveCard } from "../ui/LiveCard";
import { SessionRow } from "../ui/SessionRow";

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Burning the midnight oil" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export default function Dashboard() {
  const { settings, goals } = useApp();
  const { breakdown, segments, loading } = useSegments();
  const recent = useRecentSessions(6);
  const navigate = useNavigate();
  const [goalsOpen, setGoalsOpen] = useState(false);
  const now = Date.now() / 1000;

  const stats = useMemo(() => {
    const today = sumRange(breakdown, startOfDay(now), addDays(startOfDay(now), 1));
    const week = sumRange(breakdown, startOfWeek(now, settings.weekStart), addDays(startOfWeek(now, settings.weekStart), 7));
    const total = segments.reduce((a, s) => a + s.durationSeconds, 0);
    const st = streaks(breakdown, now, settings.streakMinMinutes * 60);
    const series = daySeries(breakdown, addDays(startOfDay(now), -13), 14);
    return { today, week, total, st, series };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breakdown, segments, settings.weekStart, settings.streakMinMinutes]);

  const dailyGoal = goals.find((g) => g.active && g.period === "day" && g.instrumentId === null);
  const todayKey = dayKey(now);

  return (
    <div>
      <header className="mb-6">
        <div className="label mb-1">{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
          {greeting()}, {settings.displayName}.
        </h1>
      </header>

      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <LiveCard />
        <div className="grid grid-cols-2 gap-4">
          <Stat label="Today" value={formatDuration(stats.today)} accent hint={dailyGoal ? `goal ${formatDuration(dailyGoal.targetSeconds)}` : undefined} />
          <Stat label="This week" value={formatDuration(stats.week)} />
          <Stat label="All time" value={formatHours(stats.total)} hint={`${recent.length ? "since your first session" : "start your first session"}`} />
          <Stat
            label="Streak"
            value={
              <span className="inline-flex items-center gap-1">
                <FlameIcon size={22} className={stats.st.current > 0 ? "text-[var(--live)]" : "text-[var(--text-dim)]"} />
                {stats.st.current}d
              </span>
            }
            hint={`best ${stats.st.longest}d · ${settings.streakMinMinutes}+ min/day`}
          />
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <div className="label">Last 14 days</div>
              <div className="font-display text-xl font-semibold">Practice rhythm</div>
            </div>
            <Link to="/analytics" className="text-sm font-semibold text-[var(--accent)]">
              Analytics →
            </Link>
          </div>
          {loading ? (
            <div className="h-[180px]" />
          ) : (
            <StackedBars
              goalLine={dailyGoal?.targetSeconds}
              data={stats.series.map((d) => ({
                key: d.key,
                label: new Date(d.start * 1000).toLocaleDateString(undefined, { weekday: "narrow" }),
                title: new Date(d.start * 1000).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }),
                highlight: d.key === todayKey,
                stacks: [...d.byInstrument.entries()].map(([id, value]) => ({ id, value })),
              }))}
            />
          )}
        </section>

        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <div className="label">Goals</div>
              <div className="font-display text-xl font-semibold">Keep the beat</div>
            </div>
            <button className="btn !px-3 !py-1.5 text-xs" onClick={() => setGoalsOpen(true)}>
              <TargetIcon size={14} /> Manage
            </button>
          </div>
          <GoalsList breakdown={breakdown} />
        </section>
      </div>

      <section className="card mt-4 p-3 sm:p-4">
        <div className="mb-1 flex items-center justify-between px-2 pt-1">
          <div className="font-display text-xl font-semibold">Recent sessions</div>
          <Link to="/history" className="text-sm font-semibold text-[var(--accent)]">
            All history →
          </Link>
        </div>
        {recent.length ? (
          recent.map((s) => <SessionRow key={s.id} s={s} onClick={() => navigate(`/history?session=${s.id}`)} />)
        ) : (
          <div className="p-2">
            <Empty title="No sessions yet">Start the microphone and play — JamTime records sessions automatically. You can also add one by hand in History.</Empty>
          </div>
        )}
      </section>
      <GoalsModal open={goalsOpen} onClose={() => setGoalsOpen(false)} />
    </div>
  );
}
