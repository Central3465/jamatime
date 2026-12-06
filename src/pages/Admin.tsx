import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAccount, useApp } from "../app/AppContext";
import type { AdminAuditEntry, AdminOverview, AdminUserRow } from "../core/api";
import { formatDuration, formatHours } from "../core/time";
import { Empty, PageHeader, Segmented, Stat, timeAgo } from "../ui/components";

/** Admin gate shared by the admin pages. */
export function AdminGate({ children }: { children: React.ReactNode }) {
  const acc = useAccount();
  if (acc.status !== "signed-in") return <Empty title="Admins only">Sign in with an admin account to moderate this server.</Empty>;
  if (acc.user?.role !== "admin") return <Empty title="Admins only">Your account isn’t an admin on this server.</Empty>;
  return <>{children}</>;
}

export function StatusBadges({ u }: { u: Pick<AdminUserRow, "role" | "bannedAt" | "leaderboardHidden"> }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {u.role === "admin" && <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[10px] font-bold uppercase">admin</span>}
      {u.bannedAt != null && <span className="rounded-full bg-[var(--live)] px-2 py-0.5 text-[10px] font-bold uppercase text-white">banned</span>}
      {u.leaderboardHidden && <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[10px] font-bold uppercase">hidden from leaderboard</span>}
    </span>
  );
}

const ACTION_LABELS: Record<string, string> = {
  ban: "banned",
  unban: "unbanned",
  hide_from_leaderboard: "hid from leaderboard",
  show_on_leaderboard: "restored to leaderboard",
  make_admin: "made admin",
  remove_admin: "removed admin from",
  void_session: "voided a session of",
  restore_session: "restored a session of",
};

export function AuditList({ entries }: { entries: AdminAuditEntry[] }) {
  if (!entries.length) return <div className="text-sm text-[var(--text-dim)]">No moderation actions yet.</div>;
  return (
    <ul className="divide-y divide-[var(--line)] text-sm">
      {entries.map((a) => (
        <li key={a.id} className="py-2">
          <b>@{a.adminUsername}</b> {ACTION_LABELS[a.action] ?? a.action} <b>{a.targetUsername ? `@${a.targetUsername}` : "a deleted user"}</b>
          <span className="text-xs text-[var(--text-dim)]"> · {timeAgo(a.createdAt)}</span>
          {a.reason && <div className="text-xs text-[var(--text-dim)]">“{a.reason}”</div>}
        </li>
      ))}
    </ul>
  );
}

function AdminHome() {
  const { account, toast } = useApp();
  const navigate = useNavigate();
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUserRow[] | null>(null);
  const [audit, setAudit] = useState<AdminAuditEntry[]>([]);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "banned" | "hidden" | "admins">("all");
  const [sort, setSort] = useState<"recent" | "verified7d">("verified7d");

  useEffect(() => {
    account.api.adminOverview().then(setOverview, (e) => toast(String(e.message ?? e), "error"));
    account.api.adminAudit().then(setAudit, () => undefined);
  }, [account, toast]);

  useEffect(() => {
    const t = setTimeout(() => {
      account.api.adminUsers(q, filter, sort).then(setUsers, (e) => toast(String(e.message ?? e), "error"));
    }, 200);
    return () => clearTimeout(t);
  }, [account, toast, q, filter, sort]);

  return (
    <div>
      <PageHeader eyebrow="Admin" title="Moderation" />
      {overview && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label="Musicians" value={overview.users} hint={`${overview.activeLast24h} active in the last 24 h`} />
          <Stat label="Verified this week" value={formatHours(overview.verifiedLast7dSeconds)} accent />
          <Stat label="Heartbeats stored" value={overview.heartbeats.toLocaleString()} />
          <Stat label="Moderated" value={`${overview.banned} banned`} hint={`${overview.hidden} hidden · ${overview.admins} admin${overview.admins === 1 ? "" : "s"}`} />
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_20rem]">
        <section className="card p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input className="input !w-56" placeholder="Search username or name" aria-label="Search users" value={q} onChange={(e) => setQ(e.target.value)} />
            <Segmented
              label="Filter"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "banned", label: "Banned" },
                { value: "hidden", label: "Hidden" },
                { value: "admins", label: "Admins" },
              ]}
            />
            <select className="input !w-auto !py-1.5 text-sm" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="verified7d">Most verified this week</option>
              <option value="recent">Recently active</option>
            </select>
          </div>
          {!users ? (
            <div className="p-6 text-sm text-[var(--text-dim)]">Loading…</div>
          ) : users.length === 0 ? (
            <Empty title="No matching users" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label="Users">
                <thead className="text-left text-xs text-[var(--text-dim)]">
                  <tr>
                    <th className="py-2 pr-3 font-semibold">Musician</th>
                    <th className="py-2 pr-3 text-right font-semibold">Verified 7d</th>
                    <th className="py-2 pr-3 text-right font-semibold">All time</th>
                    <th className="py-2 pr-3 text-right font-semibold">Heartbeats</th>
                    <th className="py-2 font-semibold">Last sync</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id} className="cursor-pointer border-t border-[var(--line)] hover:bg-[var(--surface-2)]" onClick={() => navigate(`/admin/users/${u.id}`)}>
                      <td className="py-2 pr-3">
                        <Link to={`/admin/users/${u.id}`} className="font-semibold hover:underline" onClick={(e) => e.stopPropagation()}>
                          {u.displayName}
                        </Link>{" "}
                        <span className="text-xs text-[var(--text-dim)]">@{u.username}</span> <StatusBadges u={u} />
                      </td>
                      <td className="num py-2 pr-3 text-right">{formatDuration(u.verified7dSeconds)}</td>
                      <td className="num py-2 pr-3 text-right">{formatHours(u.verifiedAllSeconds)}</td>
                      <td className="num py-2 pr-3 text-right">{u.heartbeatCount.toLocaleString()}</td>
                      <td className="py-2 text-xs text-[var(--text-dim)]">{timeAgo(u.lastSyncAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="card p-4">
          <div className="mb-2 font-display text-lg font-semibold">Recent actions</div>
          <AuditList entries={audit.slice(0, 30)} />
        </section>
      </div>
    </div>
  );
}

export default function Admin() {
  return (
    <AdminGate>
      <AdminHome />
    </AdminGate>
  );
}
