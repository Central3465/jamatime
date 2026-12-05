import { Link } from "react-router-dom";
import { useApp, useLive } from "../app/AppContext";
import { formatClock } from "../core/time";
import { InstrumentBadge } from "./components";
import { LiveIcon } from "./icons";

/** Compact "now playing" card for the dashboard. */
export function LiveCard() {
  const live = useLive();
  const { instrumentName, live: ctl } = useApp();
  const on = live.mic === "on";
  const t = live.tracker;
  const status = !on
    ? "Microphone off"
    : t.status === "playing"
      ? "Tracking practice"
      : t.status === "paused"
        ? "Paused — waiting for you to play"
        : "Listening for an instrument…";
  return (
    <div className="card relative overflow-hidden p-5">
      <div
        className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full opacity-25 blur-2xl"
        style={{ background: on && t.status === "playing" ? "var(--live)" : "var(--accent)" }}
      />
      <div className="label">Now</div>
      <div className="mt-3 flex items-center gap-4">
        <InstrumentBadge id={on ? live.engine.instrumentId : null} size={56} ring={t.status === "playing"} />
        <div className="min-w-0 flex-1">
          <div className="font-display text-2xl font-semibold">
            {on && (t.status === "playing" || live.engine.instrumentId) ? instrumentName(t.instrumentId ?? live.engine.instrumentId) : "Ready when you are"}
          </div>
          <div className="text-sm text-[var(--text-dim)]">{status}</div>
        </div>
        {t.sessionId && <div className="num font-display text-3xl font-semibold text-[var(--accent)]">{formatClock(t.liveSeconds)}</div>}
      </div>
      <div className="mt-4 flex gap-2">
        {on ? (
          <>
            <Link to="/live" className="btn btn-primary">
              Open live view
            </Link>
            <button className="btn" onClick={() => void ctl.stop()}>
              Stop
            </button>
          </>
        ) : (
          <Link to="/live" className="btn btn-primary">
            <LiveIcon size={16} /> Start practising
          </Link>
        )}
      </div>
    </div>
  );
}
