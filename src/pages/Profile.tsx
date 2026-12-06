import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAccount, useApp } from "../app/AppContext";
import type { Profile as ProfileData } from "../core/api";
import { UNKNOWN_INSTRUMENT_COLOR } from "../core/instruments";
import { DEFAULT_SETTINGS } from "../core/settings";
import { dailyBreakdown, daySeries, streaks } from "../core/stats";
import { addDays, formatDuration, formatHours, startOfDay } from "../core/time";
import { Heatmap, InstrumentBars, InstrumentLookupContext, StackedBars, type InstrumentLookup } from "../ui/charts";
import { Avatar, Empty, Stat, timeAgo } from "../ui/components";
import { LockIcon, TrophyIcon } from "../ui/icons";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export default function Profile() {
  const { username = "" } = useParams();
  const { account, instrumentName, instrumentColor } = useApp();
  const acc = useAccount();
  const [data, setData] = useState<ProfileData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    account.api.profile(username).then(
      (p) => !cancelled && setData(p),
      (e) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [account, username, acc.sync.lastSyncAt]);

  // Their instruments (custom ones included) win over this device's catalogue.
  const lookup = useMemo<InstrumentLookup>(() => {
    const m = new Map((data?.instruments ?? []).filter((i) => i.id).map((i) => [i.id!, i]));
    return {
      instrumentName: (id) => (id && m.get(id)?.name) || instrumentName(id),
      instrumentColor: (id) => (id && m.get(id)?.color) || (id === null ? UNKNOWN_INSTRUMENT_COLOR : instrumentColor(id)),
    };
  }, [data, instrumentName, instrumentColor]);

  const charts = useMemo(() => {
    if (!data || data.isPrivate) return null;
    // Hourly buckets behave like 1-hour segments, so the app's own stats code
    // re-buckets them into *this viewer's* local days.
    const segs = data.hourly.map(([h, instrumentId, s]) => ({ instrumentId, startedAt: h, endedAt: h + 3600, durationSeconds: s }));
    const breakdown = dailyBreakdown(segs);
    const now = Date.now() / 1000;
    const st = streaks(breakdown, now, DEFAULT_SETTINGS.streakMinMinutes * 60);
    const days30 = daySeries(breakdown, addDays(startOfDay(now), -29), 30);
    const heat = daySeries(breakdown, addDays(startOfDay(now), -364), 365);
    const totals = new Map(data.instruments.map((i) => [i.id, i.seconds] as [string | null, number]));
    return { st, days30, heat, totals };
  }, [data]);

  if (error) return <Empty title="Profile unavailable">{error}</Empty>;
  if (!data) return <div className="h-40" />;

  const u = data.user;
  const isMe = acc.user?.id === u.id;
  const main = data.instruments[0];

  return (
    <InstrumentLookupContext.Provider value={lookup}>
      <div className="card relative mb-6 overflow-hidden p-6">
        <div className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(120% 160% at 0% 0%, color-mix(in oklab, ${main?.color ?? "var(--accent)"} 22%, transparent), transparent 55%)` }} />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-5">
          <Avatar name={u.displayName} color={main?.color} size={72} />
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{u.displayName}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--text-dim)]">
              <span>@{u.username}</span>
              {u.role === "admin" && <span className="rounded-full border border-[var(--line)] px-2 text-xs font-bold">admin</span>}
              <span>joined {new Date(u.createdAt * 1000).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
              {!data.isPrivate && data.stats.lastPracticeAt && <span>last practised {timeAgo(data.stats.lastPracticeAt)}</span>}
            </div>
            {u.bio && <p className="mt-3 max-w-2xl whitespace-pre-wrap">{u.bio}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:flex-col sm:items-end">
            {data.stats.rank7d && (
              <Link to="/leaderboard" className="flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-4 py-2 font-semibold">
                <TrophyIcon size={18} /> #{data.stats.rank7d} this week
              </Link>
            )}
            {isMe && (
              <Link to="/account" className="btn">
                Edit profile
              </Link>
            )}
          </div>
        </div>
      </div>

      {data.isPrivate ? (
        <Empty title="This profile is private">
          <span className="inline-flex items-center gap-2">
            <LockIcon size={16} /> {u.displayName} keeps their practice statistics to themselves.
          </span>
        </Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Total practice" value={formatHours(data.stats.totalSeconds)} accent hint={`${plural(data.stats.sessionCount, "session")}`} />
            <Stat
              label="Mic-verified"
              value={formatHours(data.stats.verifiedSeconds)}
              hint={data.stats.manualSeconds > 0 ? `${formatDuration(data.stats.manualSeconds)} logged manually` : "all detected automatically"}
            />
            <Stat label="Last 7 days" value={formatDuration(data.stats.last7DaysSeconds)} />
            <Stat label="Streak" value={plural(charts!.st.current, "day")} hint={`longest ${plural(charts!.st.longest, "day")}`} />
          </div>

          <section className="card mt-4 p-5">
            <div className="mb-4 font-display text-xl font-semibold">The last 30 days</div>
            <StackedBars
              height={200}
              labelEvery={3}
              data={charts!.days30.map((d) => ({
                key: d.key,
                label: String(new Date(d.start * 1000).getDate()),
                title: new Date(d.start * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
                stacks: [...d.byInstrument.entries()].map(([id, value]) => ({ id, value })),
              }))}
            />
          </section>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <section className="card p-5">
              <div className="mb-4 font-display text-xl font-semibold">Instruments</div>
              <InstrumentBars totals={charts!.totals} />
            </section>
            <section className="card p-5">
              <div className="mb-4 font-display text-xl font-semibold">Recent sessions</div>
              {data.recentSessions.length === 0 ? (
                <div className="text-sm text-[var(--text-dim)]">No sessions yet.</div>
              ) : (
                <ul className="divide-y divide-[var(--line)] text-sm">
                  {data.recentSessions.map((s) => (
                    <li key={s.startedAt} className="flex items-center justify-between gap-3 py-2">
                      <span className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: lookup.instrumentColor(s.instrumentId) }} />
                        <span className="font-semibold">{lookup.instrumentName(s.instrumentId)}</span>
                        <span className="text-xs text-[var(--text-dim)]">
                          {new Date(s.startedAt * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
                          {s.source === "manual" && " · logged manually"}
                        </span>
                      </span>
                      <span className="num font-semibold">{formatDuration(s.durationSeconds)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="card mt-4 p-5">
            <div className="mb-4 font-display text-xl font-semibold">A year of practice</div>
            <Heatmap days={charts!.heat} />
          </section>
        </>
      )}
    </InstrumentLookupContext.Provider>
  );
}
