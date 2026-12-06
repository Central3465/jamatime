import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useApp } from "../app/AppContext";
import type { AdminAuditEntry, AdminHeartbeat, AdminUserDetail, FraudSignal } from "../core/api";
import { UNKNOWN_INSTRUMENT_COLOR } from "../core/instruments";
import { addDays, formatDuration, formatHours, startOfDay } from "../core/time";
import { toLocalInput } from "../ui/SessionEditor";
import { Avatar, Empty, Modal, Stat, timeAgo } from "../ui/components";
import { AlertIcon, InfoIcon } from "../ui/icons";
import { AdminGate, AuditList, StatusBadges } from "./Admin";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clockTime = (t: number, secs = true) =>
  new Date(t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", ...(secs ? { second: "2-digit" } : {}) });

const SEVERITY = {
  high: { label: "High", color: "var(--live)", Icon: AlertIcon },
  warn: { label: "Check", color: "var(--color-amber)", Icon: AlertIcon },
  info: { label: "Note", color: "var(--text-dim)", Icon: InfoIcon },
} as const;

function Signal({ s }: { s: FraudSignal }) {
  const sev = SEVERITY[s.severity];
  return (
    <li className="flex gap-3 rounded-xl bg-[var(--surface-2)] p-3" data-testid="fraud-signal">
      <sev.Icon size={18} className="mt-0.5 shrink-0" style={{ color: sev.color }} />
      <div>
        <div className="text-sm font-semibold">
          <span className="mr-2 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase" style={{ boxShadow: `inset 0 0 0 1.5px ${sev.color}` }}>
            {sev.label}
          </span>
          {s.title}
        </div>
        <div className="mt-1 text-xs text-[var(--text-dim)]">{s.detail}</div>
      </div>
    </li>
  );
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/**
 * Heartbeat timeline: confidence (dots, coloured by instrument; hollow = earned
 * no verified time), input level (line) and the verified coverage strip.
 */
function Timeline({ hbs, from, to, color, name }: { hbs: AdminHeartbeat[]; from: number; to: number; color: (id: string | null) => string; name: (id: string | null) => string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<AdminHeartbeat | null>(null);
  const padL = 36;
  const W = width;
  const confH = 120;
  const levelTop = confH + 16;
  const levelH = 46;
  const stripTop = levelTop + levelH + 12;
  const H = stripTop + 14 + 18;
  const span = Math.max(1, to - from);
  const x = (t: number) => padL + ((t - from) / span) * (W - padL - 8);
  const yConf = (c: number) => 8 + (1 - c) * (confH - 8);
  const yLevel = (db: number) => levelTop + (Math.min(0, Math.max(-80, db)) / -80) * levelH;
  const sorted = useMemo(() => [...hbs].sort((a, b) => a.time - b.time), [hbs]);
  const levelPath = sorted
    .filter((h) => h.levelDb != null && h.status === "playing")
    .map((h, i, arr) => `${i === 0 || h.time - arr[i - 1].time > 65 ? "M" : "L"}${x(h.time).toFixed(1)},${yLevel(h.levelDb!).toFixed(1)}`)
    .join("");
  const ticks = useMemo(() => {
    const steps = [60, 300, 900, 1800, 3600, 7200, 10800, 21600];
    const step = steps.find((s) => span / s <= 8) ?? 43200;
    const out: number[] = [];
    for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push(t);
    return out;
  }, [from, to, span]);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = from + ((e.clientX - rect.left - padL) / (W - padL - 8)) * span;
    let best: AdminHeartbeat | null = null;
    let bd = Infinity;
    for (const h of sorted) {
      const d = Math.abs(h.time - t);
      if (d < bd) {
        bd = d;
        best = h;
      }
    }
    setHover(best && Math.abs(x(best.time) - (e.clientX - rect.left)) < 24 ? best : null);
  };

  return (
    <div ref={ref} className="relative">
      <svg width={W} height={H} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label="Heartbeat timeline">
        {[0, 0.5, 1].map((c) => (
          <g key={c}>
            <line x1={padL} x2={W - 8} y1={yConf(c)} y2={yConf(c)} stroke="var(--line)" />
            <text x={padL - 6} y={yConf(c) + 3} textAnchor="end" fontSize={10} fill="var(--text-dim)">
              {Math.round(c * 100)}%
            </text>
          </g>
        ))}
        <text x={padL - 6} y={levelTop + 10} textAnchor="end" fontSize={10} fill="var(--text-dim)">
          dB
        </text>
        <line x1={padL} x2={W - 8} y1={levelTop + levelH} y2={levelTop + levelH} stroke="var(--line)" />
        <path d={levelPath} fill="none" stroke="var(--text-dim)" strokeWidth={1.2} opacity={0.8} />
        {/* verified coverage */}
        <rect x={padL} y={stripTop} width={W - padL - 8} height={10} rx={4} fill="var(--surface-2)" />
        {sorted
          .filter((h) => h.verifiedSeconds > 0)
          .map((h, i) => (
            <rect key={i} x={x(h.time - h.verifiedSeconds)} y={stripTop} width={Math.max(1, x(h.time) - x(h.time - h.verifiedSeconds))} height={10} fill="var(--accent)" />
          ))}
        <text x={padL - 6} y={stripTop + 9} textAnchor="end" fontSize={10} fill="var(--text-dim)">
          ✓
        </text>
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={H - 4} textAnchor="middle" fontSize={10} fill="var(--text-dim)">
            {clockTime(t, false)}
          </text>
        ))}
        {sorted.map((h, i) =>
          h.status === "paused" ? (
            <line key={i} x1={x(h.time)} x2={x(h.time)} y1={confH - 6} y2={confH + 4} stroke="var(--text)" strokeWidth={1.5} />
          ) : (
            <circle
              key={i}
              cx={x(h.time)}
              cy={yConf(h.confidence)}
              r={hover === h ? 4.5 : 2.6}
              fill={h.verifiedSeconds > 0 ? color(h.instrumentId) : "var(--surface)"}
              stroke={color(h.instrumentId)}
              strokeWidth={1.2}
            />
          ),
        )}
        {hover && <line x1={x(hover.time)} x2={x(hover.time)} y1={4} y2={stripTop + 10} stroke="var(--text-dim)" strokeDasharray="3 3" />}
      </svg>
      {hover && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs shadow-xl"
          style={{ left: Math.min(W - 110, Math.max(110, x(hover.time))), top: 0 }}
        >
          <div className="font-semibold">
            {clockTime(hover.time)} · {hover.status}
          </div>
          <div>
            {name(hover.instrumentId)} · {Math.round(hover.confidence * 100)}% · {hover.levelDb ?? "—"} dB
          </div>
          <div className="text-[var(--text-dim)]">
            +{hover.verifiedSeconds.toFixed(1)} s verified · {hover.device} · {hover.source}
          </div>
        </div>
      )}
    </div>
  );
}

function toCsv(rows: AdminHeartbeat[]): string {
  const cols: (keyof AdminHeartbeat)[] = ["time", "receivedAt", "sessionId", "status", "instrumentId", "confidence", "levelDb", "verifiedSeconds", "source", "detector", "device", "platform", "id"];
  const esc = (v: unknown) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

function HeartbeatExplorer({ userId, detail, sessionFilter, setSessionFilter }: { userId: string; detail: AdminUserDetail; sessionFilter: string | null; setSessionFilter: (s: string | null) => void }) {
  const { account, toast } = useApp();
  const latest = detail.devices.reduce((m, d) => Math.max(m, d.last), 0);
  const [day, setDay] = useState(() => startOfDay(latest || Date.now() / 1000));
  const [hbs, setHbs] = useState<AdminHeartbeat[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState(200);

  const session = sessionFilter ? detail.sessions.find((s) => s.id === sessionFilter) : null;
  const from = session ? session.startedAt - 30 : day;
  const to = session ? session.endedAt + 30 : addDays(day, 1);

  const load = useCallback(
    async (before?: string) => {
      setLoading(true);
      try {
        const page = await account.api.adminHeartbeats(userId, { from, to, session: sessionFilter ?? undefined, before, limit: 5000 });
        setHbs((prev) => (before ? [...prev, ...page.heartbeats] : page.heartbeats));
        setTotal(page.total);
        setCursor(page.nextBefore);
      } catch (e) {
        toast(errText(e), "error");
      } finally {
        setLoading(false);
      }
    },
    [account, userId, from, to, sessionFilter, toast],
  );
  useEffect(() => {
    setRows(200);
    void load();
  }, [load]);

  const inst = useMemo(() => new Map(detail.instruments.map((i) => [i.id, i])), [detail.instruments]);
  const color = (id: string | null) => (id ? (inst.get(id)?.color ?? UNKNOWN_INSTRUMENT_COLOR) : UNKNOWN_INSTRUMENT_COLOR);
  const name = (id: string | null) => (id ? (inst.get(id)?.name ?? id) : "Unidentified");
  const verified = hbs.reduce((a, h) => a + h.verifiedSeconds, 0);
  // Zoom the timeline to the loaded heartbeats (at least 10 minutes wide), not the whole day.
  const extent = useMemo<[number, number]>(() => {
    if (!hbs.length) return [from, to];
    let a = Infinity;
    let b = -Infinity;
    for (const h of hbs) {
      a = Math.min(a, h.time);
      b = Math.max(b, h.time);
    }
    const pad = Math.max(300 - (b - a) / 2, (b - a) * 0.03);
    return [Math.max(from, a - pad), Math.min(to, b + pad)];
  }, [hbs, from, to]);
  const shownIds = [...new Set(hbs.filter((h) => h.status === "playing").map((h) => h.instrumentId))];

  return (
    <section className="card mt-4 p-5" id="heartbeats">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-display text-xl font-semibold">Heartbeats</div>
          <div className="text-xs text-[var(--text-dim)]">
            {total.toLocaleString()} in range · {hbs.length.toLocaleString()} loaded · {formatDuration(verified, { seconds: true })} verified
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {session ? (
            <>
              <span className="rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold">
                Session {new Date(session.startedAt * 1000).toLocaleString()} ({formatDuration(session.durationSeconds)})
              </span>
              <button className="btn" onClick={() => setSessionFilter(null)}>
                Show whole day
              </button>
            </>
          ) : (
            <>
              <button className="btn !px-3" aria-label="Previous day" onClick={() => setDay((d) => addDays(d, -1))}>
                ‹
              </button>
              <input
                className="input !w-auto"
                type="date"
                aria-label="Day"
                value={toLocalInput(day).slice(0, 10)}
                onChange={(e) => e.target.value && setDay(startOfDay(new Date(`${e.target.value}T12:00`).getTime() / 1000))}
              />
              <button className="btn !px-3" aria-label="Next day" onClick={() => setDay((d) => addDays(d, 1))}>
                ›
              </button>
            </>
          )}
          <button
            className="btn"
            disabled={!hbs.length}
            onClick={() => {
              const url = URL.createObjectURL(new Blob([toCsv(hbs)], { type: "text/csv" }));
              const a = document.createElement("a");
              a.href = url;
              a.download = `heartbeats-${detail.user.username}-${toLocalInput(from).slice(0, 10)}.csv`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            CSV
          </button>
        </div>
      </div>

      {loading && !hbs.length ? (
        <div className="p-6 text-sm text-[var(--text-dim)]">Loading…</div>
      ) : !hbs.length ? (
        <Empty title="No heartbeats in this range">Pick another day, or inspect a session below.</Empty>
      ) : (
        <>
          <Timeline hbs={hbs} from={extent[0]} to={extent[1]} color={color} name={name} />
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-dim)]">
            {shownIds.map((id) => (
              <span key={id ?? "null"} className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: color(id) }} />
                {name(id)}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border border-[var(--text-dim)]" /> hollow = no verified time
            </span>
            <span>| = pause marker</span>
            <span>line = input level</span>
            <span>strip = verified time</span>
          </div>
          {cursor && (
            <button className="btn mt-3" disabled={loading} onClick={() => void load(cursor)}>
              Load older heartbeats
            </button>
          )}
          <div className="mt-4 max-h-[28rem] overflow-auto rounded-xl border border-[var(--line)]">
            <table className="w-full text-xs" aria-label="Heartbeat log">
              <thead className="sticky top-0 bg-[var(--surface)] text-left text-[var(--text-dim)]">
                <tr>
                  {["Time", "Uploaded", "Status", "Instrument", "Conf.", "Level", "Verified", "Source", "Device", "Detector"].map((h) => (
                    <th key={h} className="px-2 py-1.5 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="num">
                {hbs.slice(0, rows).map((h) => (
                  <tr key={h.id} className="border-t border-[var(--line)]">
                    <td className="whitespace-nowrap px-2 py-1">{clockTime(h.time)}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-[var(--text-dim)]">{h.receivedAt - h.time > 120 ? `+${formatDuration(h.receivedAt - h.time)}` : "live"}</td>
                    <td className="px-2 py-1">{h.status}</td>
                    <td className="whitespace-nowrap px-2 py-1">
                      <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: color(h.instrumentId) }} />
                      {name(h.instrumentId)}
                    </td>
                    <td className="px-2 py-1">{Math.round(h.confidence * 100)}%</td>
                    <td className="px-2 py-1">{h.levelDb ?? "—"}</td>
                    <td className="px-2 py-1">{h.verifiedSeconds > 0 ? `+${h.verifiedSeconds.toFixed(1)}s` : "—"}</td>
                    <td className="px-2 py-1">{h.source}</td>
                    <td className="px-2 py-1">{h.device}</td>
                    <td className="px-2 py-1 text-[var(--text-dim)]">{h.detector}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {hbs.length > rows && (
              <button className="w-full py-2 text-xs font-semibold text-[var(--accent)]" onClick={() => setRows((r) => r + 500)}>
                Show more rows ({hbs.length - rows} hidden)
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function ReasonModal({ open, title, action, danger, onClose, onConfirm, required = true }: { open: boolean; title: string; action: string; danger?: boolean; required?: boolean; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setReason(""), [open]);
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <label className="block text-sm font-semibold" htmlFor="mod-reason">
        Reason {required ? "" : "(optional)"}
      </label>
      <textarea id="mod-reason" className="input mt-1 min-h-[80px]" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Recorded in the audit log." />
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className={`btn ${danger ? "btn-live" : "btn-primary"}`}
          disabled={busy || (required && !reason.trim())}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm(reason.trim());
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {action}
        </button>
      </div>
    </Modal>
  );
}

function AdminUserPage() {
  const { id = "" } = useParams();
  const { account, toast } = useApp();
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [audit, setAudit] = useState<AdminAuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { kind: "ban" | "unban" | "hide" | "void"; sessionId?: string }>(null);
  const [sessionFilter, setSessionFilter] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => {
    account.api.adminUser(id).then(setDetail, (e) => setError(errText(e)));
    account.api.adminAudit(id).then(setAudit, () => undefined);
  }, [account, id]);
  useEffect(reload, [reload]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg, "success");
      reload();
      setVersion((v) => v + 1);
    } catch (e) {
      toast(errText(e), "error");
    }
  };

  if (error) return <Empty title="Couldn’t load this user">{error}</Empty>;
  if (!detail) return <div className="h-40" />;
  const u = detail.user;
  const me = account.state.user?.id === u.id;

  return (
    <div>
      <Link to="/admin" className="text-sm text-[var(--text-dim)] hover:underline">
        ← All users
      </Link>
      <header className="mb-5 mt-2 flex flex-wrap items-center gap-4">
        <Avatar name={u.displayName} size={56} />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-3xl font-semibold tracking-tight">{u.displayName}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--text-dim)]">
            @{u.username} · joined {new Date(u.createdAt * 1000).toLocaleDateString()} · last seen {timeAgo(u.lastSeenAt)} · {u.timezone} <StatusBadges u={u} />
          </div>
          {u.bannedAt != null && (
            <div role="status" className="mt-2 rounded-xl bg-[color-mix(in_oklab,var(--live)_16%,transparent)] px-3 py-2 text-sm">
              Banned {timeAgo(u.bannedAt)}
              {u.bannedBy ? ` by @${u.bannedBy}` : ""}: “{u.banReason}”
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className="btn" to={`/u/${u.username}`}>
            Profile
          </Link>
          {u.bannedAt == null ? (
            <button className="btn btn-live" disabled={me || u.role === "admin"} title={u.role === "admin" ? "Remove their admin role first" : undefined} onClick={() => setModal({ kind: "ban" })}>
              Ban…
            </button>
          ) : (
            <button className="btn" onClick={() => setModal({ kind: "unban" })}>
              Unban…
            </button>
          )}
          {u.leaderboardHidden ? (
            <button className="btn" onClick={() => void act(() => account.api.adminPatch(u.id, { leaderboardHidden: false }), "Back on the leaderboard")}>
              Show on leaderboard
            </button>
          ) : (
            <button className="btn" onClick={() => setModal({ kind: "hide" })}>
              Hide from leaderboard…
            </button>
          )}
          <button
            className="btn"
            disabled={me || u.bannedAt != null}
            onClick={() =>
              void act(() => account.api.adminPatch(u.id, { role: u.role === "admin" ? "user" : "admin" }), u.role === "admin" ? "Admin role removed" : "Now an admin")
            }
          >
            {u.role === "admin" ? "Remove admin" : "Make admin"}
          </button>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Verified this week" value={formatDuration(u.verified7dSeconds)} accent />
        <Stat label="Verified all time" value={formatHours(u.verifiedAllSeconds)} />
        <Stat label="Heartbeats" value={u.heartbeatCount.toLocaleString()} hint={`last sync ${timeAgo(u.lastSyncAt)}`} />
        <Stat label="Sessions" value={detail.sessions.length} hint={`${detail.sessions.filter((s) => s.voidedAt).length} voided · ${detail.sessions.filter((s) => s.source === "manual").length} manual`} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <section className="card p-5">
          <div className="mb-1 font-display text-xl font-semibold">Signals</div>
          <p className="mb-3 text-xs text-[var(--text-dim)]">Automatic checks over the last 90 days. They point at things to inspect — none of them is proof on its own.</p>
          {detail.signals.length === 0 ? (
            <div className="rounded-xl bg-[var(--surface-2)] p-3 text-sm">Nothing unusual in this account’s heartbeats.</div>
          ) : (
            <ul className="space-y-2">
              {detail.signals.map((s) => (
                <Signal key={s.id} s={s} />
              ))}
            </ul>
          )}
        </section>
        <section className="card p-5">
          <div className="mb-3 font-display text-xl font-semibold">Devices</div>
          {detail.devices.length === 0 ? (
            <div className="text-sm text-[var(--text-dim)]">No heartbeats yet.</div>
          ) : (
            <ul className="divide-y divide-[var(--line)] text-sm">
              {detail.devices.map((d, i) => (
                <li key={i} className="py-2">
                  <div className="font-semibold">
                    {d.device || "unknown"} <span className="text-xs font-normal text-[var(--text-dim)]">· {d.platform}</span>
                  </div>
                  <div className="text-xs text-[var(--text-dim)]">
                    {d.heartbeats.toLocaleString()} heartbeats · {d.detector} · {new Date(d.first * 1000).toLocaleDateString()} – {new Date(d.last * 1000).toLocaleDateString()}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="staff my-4" />
          <div className="mb-2 font-display text-lg font-semibold">Moderation history</div>
          <AuditList entries={audit} />
        </section>
      </div>

      <HeartbeatExplorer key={`${version}`} userId={u.id} detail={detail} sessionFilter={sessionFilter} setSessionFilter={setSessionFilter} />

      <section className="card mt-4 p-5">
        <div className="mb-3 font-display text-xl font-semibold">Sessions</div>
        {detail.sessions.length === 0 ? (
          <div className="text-sm text-[var(--text-dim)]">No sessions synced.</div>
        ) : (
          <div className="max-h-[28rem] overflow-auto">
            <table className="w-full text-sm" aria-label="Sessions">
              <thead className="sticky top-0 bg-[var(--surface)] text-left text-xs text-[var(--text-dim)]">
                <tr>
                  <th className="py-1.5 pr-2 font-semibold">Started</th>
                  <th className="py-1.5 pr-2 text-right font-semibold">App time</th>
                  <th className="py-1.5 pr-2 text-right font-semibold">Verified</th>
                  <th className="py-1.5 pr-2 font-semibold">Kind</th>
                  <th className="py-1.5 pr-2 font-semibold">Device</th>
                  <th className="py-1.5 font-semibold" />
                </tr>
              </thead>
              <tbody>
                {detail.sessions.map((s) => (
                  <tr key={s.id} className={`border-t border-[var(--line)] ${s.voidedAt || s.deletedAt ? "opacity-60" : ""} ${sessionFilter === s.id ? "bg-[var(--surface-2)]" : ""}`}>
                    <td className="whitespace-nowrap py-1.5 pr-2">{new Date(s.startedAt * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                    <td className="num py-1.5 pr-2 text-right">{formatDuration(s.durationSeconds)}</td>
                    <td className="num py-1.5 pr-2 text-right">{formatDuration(s.verifiedSeconds)}</td>
                    <td className="py-1.5 pr-2 text-xs">
                      {s.source}
                      {s.edited && " · edited"}
                      {s.status === "active" && " · live"}
                      {s.deletedAt && " · deleted by user"}
                      {s.voidedAt && <b className="text-[var(--live)]"> · voided</b>}
                      <span className="text-[var(--text-dim)]"> · {s.heartbeatCount} hb</span>
                    </td>
                    <td className="py-1.5 pr-2 text-xs text-[var(--text-dim)]">{s.device}</td>
                    <td className="whitespace-nowrap py-1.5 text-right">
                      {s.heartbeatCount > 0 && (
                        <button
                          className="btn btn-ghost !px-2 !py-1 text-xs"
                          onClick={() => {
                            setSessionFilter(s.id);
                            document.getElementById("heartbeats")?.scrollIntoView({ behavior: "smooth" });
                          }}
                        >
                          Inspect
                        </button>
                      )}
                      {s.voidedAt ? (
                        <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => void act(() => account.api.adminVoid(u.id, s.id, false), "Session restored")}>
                          Restore
                        </button>
                      ) : (
                        s.heartbeatCount > 0 && (
                          <button className="btn btn-ghost !px-2 !py-1 text-xs" onClick={() => setModal({ kind: "void", sessionId: s.id })}>
                            Void…
                          </button>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <button className="btn mt-3" onClick={() => void act(() => account.api.adminRecompute(u.id), "Verified time recomputed")}>
          Recompute verified time
        </button>
      </section>

      <ReasonModal
        open={modal?.kind === "ban"}
        title={`Ban @${u.username}?`}
        action="Ban account"
        danger
        onClose={() => setModal(null)}
        onConfirm={(r) => act(() => account.api.adminBan(u.id, r), "Account banned")}
      />
      <ReasonModal open={modal?.kind === "unban"} title={`Unban @${u.username}?`} action="Unban" required={false} onClose={() => setModal(null)} onConfirm={(r) => act(() => account.api.adminUnban(u.id, r), "Account unbanned")} />
      <ReasonModal
        open={modal?.kind === "hide"}
        title={`Hide @${u.username} from the leaderboard?`}
        action="Hide"
        required={false}
        onClose={() => setModal(null)}
        onConfirm={(r) => act(() => account.api.adminPatch(u.id, { leaderboardHidden: true, reason: r }), "Hidden from the leaderboard")}
      />
      <ReasonModal
        open={modal?.kind === "void"}
        title="Void this session?"
        action="Void session"
        danger
        onClose={() => setModal(null)}
        onConfirm={(r) => act(() => account.api.adminVoid(u.id, modal!.sessionId!, true, r), "Session voided")}
      />
    </div>
  );
}

export default function AdminUser() {
  return (
    <AdminGate>
      <AdminUserPage />
    </AdminGate>
  );
}
