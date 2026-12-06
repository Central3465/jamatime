import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAccount, useApp } from "../app/AppContext";
import type { Leaderboard as Board, LeaderboardEntry, LeaderboardPeriod } from "../core/api";
import { formatDuration } from "../core/time";
import { Avatar, Empty, InstrumentSelect, PageHeader, Segmented, timeAgo } from "../ui/components";
import { InfoIcon, TrophyIcon } from "../ui/icons";

const PERIODS: { value: LeaderboardPeriod; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "All time" },
];

function Row({ e, max }: { e: LeaderboardEntry; max: number }) {
  const medal = e.rank <= 3 ? ["#d9a62a", "#a8a29a", "#b87a4b"][e.rank - 1] : null;
  return (
    <li
      className={`relative grid grid-cols-[2.5rem_auto_1fr_auto] items-center gap-3 rounded-2xl px-3 py-2.5 ${e.isMe ? "bg-[color-mix(in_oklab,var(--accent)_14%,transparent)] ring-1 ring-[var(--accent)]" : "hover:bg-[var(--surface-2)]"}`}
      data-testid="leaderboard-row"
    >
      <span className="num text-center font-display text-xl font-semibold" style={medal ? { color: medal } : undefined} aria-label={`Rank ${e.rank}`}>
        {e.rank}
      </span>
      <Avatar name={e.displayName} color={e.topInstrument?.color} size={38} />
      <span className="min-w-0">
        <Link to={`/u/${e.username}`} className="block truncate font-semibold hover:underline">
          {e.displayName}
          {e.isMe && <span className="ml-2 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-bold text-[var(--bg)]">YOU</span>}
        </Link>
        <span className="flex items-center gap-2 text-xs text-[var(--text-dim)]">
          @{e.username}
          {e.topInstrument && (
            <span className="inline-flex items-center gap-1">
              · <span className="h-2 w-2 rounded-full" style={{ background: e.topInstrument.color }} />
              {e.topInstrument.name}
            </span>
          )}
        </span>
        <span className="mt-1.5 block h-1.5 rounded-full bg-[var(--surface-2)]" aria-hidden>
          <span className="block h-full rounded-full" style={{ width: `${Math.max(2, (e.seconds / max) * 100)}%`, background: e.topInstrument?.color ?? "var(--accent)" }} />
        </span>
      </span>
      <span className="num text-right font-semibold">{formatDuration(e.seconds)}</span>
    </li>
  );
}

export default function Leaderboard() {
  const { account } = useApp();
  const acc = useAccount();
  const [period, setPeriod] = useState<LeaderboardPeriod>("7d");
  const [instrument, setInstrument] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    account.api.leaderboard(period, instrument).then(
      (b) => !cancelled && (setBoard(b), setLoading(false)),
      (e) => !cancelled && (setError(e instanceof Error ? e.message : String(e)), setLoading(false)),
    );
    return () => {
      cancelled = true;
    };
  }, [account, period, instrument, acc.status, acc.sync.lastSyncAt]);

  const max = board?.entries[0]?.seconds ?? 1;
  const meOutside = board?.me && !board.entries.some((e) => e.isMe) ? board.me : null;

  return (
    <div>
      <PageHeader eyebrow="Leaderboard" title="Who’s been practising">
        <Segmented label="Period" value={period} options={PERIODS} onChange={setPeriod} />
        <InstrumentSelect className="!w-auto !py-1.5 text-sm" value={instrument} onChange={setInstrument} allowAny="All instruments" />
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
        <section className="card p-3 sm:p-4">
          {loading && !board ? (
            <div className="p-8 text-center text-sm text-[var(--text-dim)]">Loading…</div>
          ) : error ? (
            <Empty title="Couldn’t load the leaderboard">{error}</Empty>
          ) : !board?.entries.length ? (
            <Empty title="Nobody yet">Be the first: sign in, play, and your verified practice appears here after the next sync.</Empty>
          ) : (
            <ol className="space-y-1" aria-label="Leaderboard">
              {board.entries.map((e) => (
                <Row key={e.username} e={e} max={max} />
              ))}
              {meOutside && (
                <>
                  <li className="px-3 text-center text-[var(--text-dim)]" aria-hidden>
                    ⋯
                  </li>
                  <Row e={meOutside} max={max} />
                </>
              )}
            </ol>
          )}
        </section>

        <aside className="space-y-4">
          <div className="card p-5">
            <div className="flex items-center gap-2 font-display text-lg font-semibold">
              <TrophyIcon size={20} /> Your standing
            </div>
            {acc.status !== "signed-in" ? (
              <p className="mt-2 text-sm text-[var(--text-dim)]">
                <Link to="/account" className="font-semibold text-[var(--accent)] underline">
                  Sign in
                </Link>{" "}
                to join the leaderboard. Your practice keeps being tracked on this device either way.
              </p>
            ) : board?.me ? (
              <div className="mt-2">
                <div className="num font-display text-4xl font-semibold text-[var(--accent)]">#{board.me.rank}</div>
                <div className="text-sm text-[var(--text-dim)]">{formatDuration(board.me.seconds)} verified in this period</div>
              </div>
            ) : (
              <p className="mt-2 text-sm text-[var(--text-dim)]">
                {acc.user?.showOnLeaderboard === false ? "You’ve hidden yourself from the leaderboard (Account → Privacy)." : "No verified practice in this period yet."}
              </p>
            )}
            {acc.status === "signed-in" && <p className="mt-3 text-xs text-[var(--text-dim)]">Last synced {timeAgo(acc.sync.lastSyncAt)}.</p>}
          </div>
          <div className="rounded-2xl border border-dashed border-[var(--line)] p-4 text-xs leading-relaxed text-[var(--text-dim)]">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-[var(--text)]">
              <InfoIcon size={15} /> How ranking works
            </div>
            Only practice your microphone verified counts, computed on the server from heartbeats the same way your app counts it. Silence never counts, the same minute on two devices
            counts once, and manual or edited sessions don’t count. Admins review suspicious heartbeats.
            {board && <div className="mt-2">Updated {timeAgo(board.generatedAt)}.</div>}
          </div>
        </aside>
      </div>
    </div>
  );
}
