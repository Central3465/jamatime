import { lazy, Suspense } from "react";
import { HashRouter, NavLink, Route, Routes, useNavigate } from "react-router-dom";
import { AppProvider, useAccount, useApp, useLive } from "./app/AppContext";
import { formatClock } from "./core/time";
import { Avatar, Toaster } from "./ui/components";
import { ChartIcon, GuitarNavIcon, HistoryIcon, HomeIcon, LiveIcon, MoonIcon, SettingsIcon, ShieldIcon, SunIcon, TrophyIcon, UserIcon } from "./ui/icons";
import Dashboard from "./pages/Dashboard";
import Live from "./pages/Live";

const History = lazy(() => import("./pages/History"));
const Analytics = lazy(() => import("./pages/Analytics"));
const Instruments = lazy(() => import("./pages/Instruments"));
const Settings = lazy(() => import("./pages/Settings"));
const Account = lazy(() => import("./pages/Account"));
const Leaderboard = lazy(() => import("./pages/Leaderboard"));
const Profile = lazy(() => import("./pages/Profile"));
const Admin = lazy(() => import("./pages/Admin"));
const AdminUser = lazy(() => import("./pages/AdminUser"));

type NavItem = { to: string; label: string; short?: string; icon: typeof HomeIcon };
const NAV: NavItem[] = [
  { to: "/", label: "Home", icon: HomeIcon },
  { to: "/live", label: "Live", icon: LiveIcon },
  { to: "/history", label: "History", icon: HistoryIcon },
  { to: "/analytics", label: "Analytics", short: "Stats", icon: ChartIcon },
  { to: "/leaderboard", label: "Leaderboard", short: "Ranks", icon: TrophyIcon },
  { to: "/instruments", label: "Instruments", icon: GuitarNavIcon },
  { to: "/account", label: "Account", short: "Me", icon: UserIcon },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];
/** The phone tab bar has room for six. Instruments and Settings are one tap away from the header and Account page. */
const MOBILE_NAV = ["/", "/live", "/history", "/analytics", "/leaderboard", "/account"];

function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="h-9 w-9" />
      <div>
        <div className="font-display text-xl font-semibold leading-none tracking-tight">JamTime</div>
        <div className="mt-0.5 hidden text-[10px] text-[var(--text-dim)] sm:block">your musical journey</div>
      </div>
    </div>
  );
}

/** Always-visible microphone indicator: privacy requires the user to always know. */
function MicPill() {
  const live = useLive();
  const navigate = useNavigate();
  const on = live.mic === "on";
  return (
    <button
      onClick={() => navigate("/live")}
      className={`flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-bold ${on ? "border-transparent bg-[var(--live)] text-white" : "border-[var(--line)] text-[var(--text-dim)]"}`}
      aria-label={on ? "Microphone is on — open live view" : "Microphone is off"}
      data-testid="mic-pill"
    >
      <span className={`h-2 w-2 rounded-full ${on ? "mic-dot-on bg-white" : "bg-[var(--text-dim)]"}`} />
      {on ? (live.tracker.status === "playing" ? `REC ${formatClock(live.tracker.liveSeconds)}` : "Mic on") : "Mic off"}
    </button>
  );
}

/** Header chip: who's signed in (or a sign-in link) and the sync state. */
function AccountChip() {
  const acc = useAccount();
  const navigate = useNavigate();
  if (acc.status !== "signed-in" || !acc.user)
    return (
      <button className="btn whitespace-nowrap !px-3 !py-1.5 text-xs" onClick={() => navigate("/account")} data-testid="account-chip">
        {acc.status === "banned" ? "Account banned" : acc.status === "expired" ? "Sign in again" : "Sign in"}
      </button>
    );
  const syncing = acc.sync.state === "syncing";
  const trouble = acc.sync.state === "error" || acc.sync.state === "offline";
  return (
    <button
      className="flex items-center gap-2 rounded-full border border-[var(--line)] py-1 pl-1 pr-3 text-xs font-bold"
      onClick={() => navigate("/account")}
      aria-label={`Account: ${acc.user.displayName}${trouble ? " (sync paused)" : ""}`}
      data-testid="account-chip"
    >
      <Avatar name={acc.user.displayName} size={24} />
      <span className="hidden max-w-[8rem] truncate sm:inline">{acc.user.displayName}</span>
      <span className={`h-1.5 w-1.5 rounded-full ${syncing ? "animate-pulse bg-[var(--accent)]" : trouble ? "bg-[var(--live)]" : "bg-[var(--color-teal)]"}`} aria-hidden />
    </button>
  );
}

function ThemeButton() {
  const { resolvedTheme, saveSettings } = useApp();
  return (
    <button className="btn btn-ghost hidden !p-2 sm:inline-flex" aria-label="Toggle theme" onClick={() => void saveSettings({ theme: resolvedTheme === "dark" ? "light" : "dark" })}>
      {resolvedTheme === "dark" ? <SunIcon size={18} /> : <MoonIcon size={18} />}
    </button>
  );
}

function Shell() {
  const acc = useAccount();
  const isAdmin = acc.status === "signed-in" && acc.user?.role === "admin";
  const nav = isAdmin ? [...NAV, { to: "/admin", label: "Admin", icon: ShieldIcon }] : NAV;
  return (
    <div className="relative z-[1] flex min-h-full">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-[var(--line)] p-5 lg:flex">
        <Logo />
        <nav className="mt-8 flex flex-col gap-1">
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${isActive ? "bg-[var(--surface-2)] text-[var(--text)]" : "text-[var(--text-dim)] hover:text-[var(--text)]"}`
              }
            >
              <Icon size={19} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto">
          <div className="staff mb-3" />
          <p className="text-[11px] leading-relaxed text-[var(--text-dim)]">Local-first. Audio is analysed on this device and never stored.</p>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[color-mix(in_oklab,var(--bg)_85%,transparent)] px-4 py-3 backdrop-blur pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-8">
          <div className="lg:hidden">
            <Logo />
          </div>
          <div className="hidden lg:block" />
          <div className="flex items-center gap-2">
            <MicPill />
            <AccountChip />
            <NavLink to="/settings" className="btn btn-ghost !p-2 lg:hidden" aria-label="Settings">
              <SettingsIcon size={18} />
            </NavLink>
            <ThemeButton />
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 pb-28 pt-6 sm:px-8 lg:pb-12">
          <Suspense fallback={<div className="h-40" />}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/live" element={<Live />} />
              <Route path="/history" element={<History />} />
              <Route path="/analytics" element={<Analytics />} />
              <Route path="/instruments" element={<Instruments />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/account" element={<Account />} />
              <Route path="/leaderboard" element={<Leaderboard />} />
              <Route path="/u/:username" element={<Profile />} />
              <Route path="/admin" element={<Admin />} />
              <Route path="/admin/users/:id" element={<AdminUser />} />
              <Route path="*" element={<Dashboard />} />
            </Routes>
          </Suspense>
        </main>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-40 flex justify-around border-t border-[var(--line)] bg-[var(--surface)] px-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 lg:hidden">
        {NAV.filter((n) => MOBILE_NAV.includes(n.to)).map(({ to, label, short, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) => `flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-bold ${isActive ? "text-[var(--accent)]" : "text-[var(--text-dim)]"}`}
          >
            <Icon size={21} />
            <span className="truncate">{short ?? label}</span>
          </NavLink>
        ))}
      </nav>
      <Toaster />
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      {/* Hash routing works identically in the browser, Tauri and Capacitor (file/custom-scheme origins). */}
      <HashRouter>
        <Shell />
      </HashRouter>
    </AppProvider>
  );
}
