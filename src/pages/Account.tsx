import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAccount, useApp } from "../app/AppContext";
import { ApiError } from "../account/api";
import { PASSWORD_MIN, USERNAME_RE, type TokenInfo } from "../core/api";
import { platformKind } from "../platform";
import { Avatar, Field, Modal, PageHeader, Toggle, timeAgo } from "../ui/components";
import { AlertIcon, CloudIcon, ShieldIcon } from "../ui/icons";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Section({ title, desc, children, id }: { title: string; desc?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="card p-5" id={id}>
      <h2 className="font-display text-xl font-semibold">{title}</h2>
      {desc && <p className="mt-1 text-sm text-[var(--text-dim)]">{desc}</p>}
      <div className="mt-4 space-y-3">{children}</div>
    </section>
  );
}

/** What leaves the device when signed in — stated plainly, next to the sign-in form. */
function WhatIsShared() {
  return (
    <div className="rounded-xl bg-[var(--surface-2)] p-4 text-sm">
      <div className="mb-1 flex items-center gap-2 font-semibold">
        <ShieldIcon size={16} /> What an account shares
      </div>
      <ul className="list-disc space-y-1 pl-5 text-[var(--text-dim)]">
        <li>Practice heartbeats: time, instrument, detection confidence, input level, device name.</li>
        <li>Session summaries (start, end, minutes per instrument), including manual sessions.</li>
        <li>Never audio — JamTime doesn’t record any. Session notes, goals and settings stay on this device.</li>
      </ul>
    </div>
  );
}

function ServerField() {
  const { account, toast } = useApp();
  const acc = useAccount();
  const [url, setUrl] = useState(acc.serverUrl);
  const [open, setOpen] = useState(platformKind() !== "web" && !acc.serverUrl);
  if (!open)
    return (
      <button className="text-xs text-[var(--text-dim)] underline" onClick={() => setOpen(true)}>
        Server: {acc.serverUrl || "this website"} — change
      </button>
    );
  return (
    <Field label="Server address" hint={platformKind() === "web" ? "Leave empty to use the server this page came from." : "The JamTime server your community uses, e.g. https://jamtime.example.org"}>
      <div className="flex gap-2">
        <input className="input" value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} inputMode="url" autoCapitalize="off" />
        <button
          type="button"
          className="btn"
          onClick={() => {
            try {
              account.setServerUrl(url);
              toast("Server saved", "success");
              setOpen(false);
            } catch (e) {
              toast(errText(e), "error");
            }
          }}
        >
          Save
        </button>
      </div>
    </Field>
  );
}

function SignIn() {
  const { account, toast, invalidate } = useApp();
  const acc = useAccount();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registrationOpen, setRegistrationOpen] = useState(true);

  useEffect(() => {
    account.api.serverConfig().then((c) => setRegistrationOpen(c.registrationOpen), () => undefined);
  }, [account, acc.serverUrl]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === "register") {
      if (!USERNAME_RE.test(username)) return setError("Usernames are 3–24 letters, numbers, _ or -");
      if (password.length < PASSWORD_MIN) return setError(`Passwords need at least ${PASSWORD_MIN} characters`);
    }
    setBusy(true);
    try {
      if (mode === "login") await account.login(username.trim(), password);
      else await account.register(username.trim(), password, displayName.trim() || undefined);
      toast(mode === "login" ? "Signed in — syncing your practice" : "Welcome to JamTime!", "success");
      setPassword("");
      invalidate();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid max-w-4xl gap-4 lg:grid-cols-[1.1fr_1fr]">
      <form className="card p-6" onSubmit={submit} aria-label={mode === "login" ? "Sign in" : "Create account"}>
        <div className="mb-5 flex gap-1 rounded-full bg-[var(--surface-2)] p-1">
          {(["login", "register"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`flex-1 rounded-full py-2 text-sm font-bold ${mode === m ? "bg-[var(--surface)] shadow" : "text-[var(--text-dim)]"}`}
            >
              {m === "login" ? "Sign in" : "Create account"}
            </button>
          ))}
        </div>
        {(acc.status === "banned" || acc.status === "expired") && acc.message && (
          <div role="alert" className={`mb-4 flex items-start gap-2 rounded-xl p-3 text-sm ${acc.status === "banned" ? "bg-[color-mix(in_oklab,var(--live)_18%,transparent)]" : "bg-[var(--surface-2)]"}`}>
            <AlertIcon size={18} className="mt-0.5 shrink-0" />
            <span>
              <b>{acc.status === "banned" ? "Account banned. " : "Signed out. "}</b>
              {acc.message}
            </span>
          </div>
        )}
        <div className="space-y-3">
          <Field label="Username">
            <input className="input" autoComplete="username" autoCapitalize="off" value={username} onChange={(e) => setUsername(e.target.value)} required />
          </Field>
          {mode === "register" && (
            <Field label="Display name" hint="Shown on the leaderboard and your profile. You can change it later.">
              <input className="input" autoComplete="nickname" maxLength={60} value={displayName} placeholder={username || "Your name"} onChange={(e) => setDisplayName(e.target.value)} />
            </Field>
          )}
          <Field label="Password" hint={mode === "register" ? `At least ${PASSWORD_MIN} characters.` : undefined}>
            <input className="input" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {error && error !== acc.message && (
            <p role="alert" className="text-sm font-semibold text-[var(--live)]">
              {error}
            </p>
          )}
          {mode === "register" && !registrationOpen && <p className="text-sm text-[var(--text-dim)]">This server isn’t accepting new accounts.</p>}
          <button className="btn btn-primary w-full justify-center" disabled={busy || !username || !password || (mode === "register" && !registrationOpen)}>
            {busy ? "One moment…" : mode === "login" ? "Sign in" : "Create account"}
          </button>
          <ServerField />
        </div>
      </form>
      <div className="space-y-4">
        <div className="card p-6">
          <div className="font-display text-2xl font-semibold leading-tight">Join the practice room</div>
          <p className="mt-2 text-sm text-[var(--text-dim)]">
            An account is optional. JamTime keeps tracking on this device either way; signing in adds a public profile, a place on the leaderboard and a backup of your practice history.
          </p>
        </div>
        <WhatIsShared />
      </div>
    </div>
  );
}

function SyncStatus() {
  const { account, toast } = useApp();
  const acc = useAccount();
  const s = acc.sync;
  const pending = s.pending.sessions + s.pending.heartbeats;
  const label =
    s.state === "syncing" ? "Syncing…" : s.state === "offline" ? "Offline — will retry" : s.state === "error" ? "Sync failed" : pending ? "Changes waiting" : "Up to date";
  return (
    <Section title="Sync" desc="Practice is uploaded in the background every minute and after each session.">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--surface-2)] p-3 text-sm">
        <span className="flex items-center gap-2">
          <CloudIcon size={18} />
          <span>
            <b data-testid="sync-state">{label}</b>
            <br />
            <span className="text-xs text-[var(--text-dim)]">
              Last synced {timeAgo(s.lastSyncAt)} · {s.pending.heartbeats} heartbeats, {s.pending.sessions} sessions pending
            </span>
          </span>
        </span>
        <button
          className="btn"
          disabled={s.state === "syncing"}
          onClick={async () => {
            await account.sync();
            const st = account.state.sync;
            if (st.state === "idle") toast("Synced", "success");
            else if (st.lastError) toast(st.lastError, "error");
          }}
        >
          Sync now
        </button>
      </div>
      {s.lastError && s.state !== "idle" && <p className="text-xs text-[var(--live)]">{s.lastError}</p>}
      <ServerField />
    </Section>
  );
}

function Devices() {
  const { account, toast } = useApp();
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const load = () => account.api.tokens().then(setTokens, (e) => toast(errText(e), "error"));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div>
      <div className="mb-2 text-sm font-semibold">Signed-in devices</div>
      {!tokens ? (
        <div className="text-xs text-[var(--text-dim)]">Loading…</div>
      ) : (
        <ul className="divide-y divide-[var(--line)] rounded-xl bg-[var(--surface-2)] text-sm">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0">
                <span className="block truncate font-semibold">{t.label || "Unknown device"}</span>
                <span className="text-xs text-[var(--text-dim)]">
                  {t.current ? "This device" : `Last active ${timeAgo(t.lastUsedAt)}`} · signed in {new Date(t.createdAt * 1000).toLocaleDateString()}
                </span>
              </span>
              {!t.current && (
                <button
                  className="btn btn-ghost !px-2 !py-1 text-xs"
                  onClick={async () => {
                    await account.api.revokeToken(t.id).catch((e) => toast(errText(e), "error"));
                    void load();
                  }}
                >
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PasswordForm() {
  const { account, toast } = useApp();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && next !== confirm;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await account.api.changePassword(cur, next);
          toast("Password changed — other devices were signed out", "success");
          setCur("");
          setNext("");
          setConfirm("");
        } catch (err) {
          toast(errText(err), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="text-sm font-semibold">Change password</div>
      <input className="input" type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={cur} onChange={(e) => setCur(e.target.value)} />
      <div className="grid gap-2 sm:grid-cols-2">
        <input className="input" type="password" autoComplete="new-password" placeholder="New password" aria-label="New password" value={next} onChange={(e) => setNext(e.target.value)} />
        <input className="input" type="password" autoComplete="new-password" placeholder="Repeat new password" aria-label="Repeat new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      {mismatch && <p className="text-xs text-[var(--live)]">The new passwords don’t match.</p>}
      <button className="btn" disabled={busy || !cur || next.length < PASSWORD_MIN || next !== confirm}>
        Update password
      </button>
    </form>
  );
}

function DeleteAccount() {
  const { account, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState("");
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>
        Delete account…
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Delete your account?">
        <p className="text-sm text-[var(--text-dim)]">
          This removes your profile, leaderboard history and everything synced to the server. Practice stored on this device is kept, and JamTime keeps tracking locally.
        </p>
        <input className="input mt-4" type="password" placeholder="Your password" aria-label="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button
            className="btn btn-live"
            disabled={!pw}
            onClick={async () => {
              try {
                await account.deleteAccount(pw);
                toast("Account deleted");
                setOpen(false);
              } catch (e) {
                toast(errText(e), "error");
              }
            }}
          >
            Delete forever
          </button>
        </div>
      </Modal>
    </>
  );
}

function AccountSettings() {
  const { account, toast, instrumentColor } = useApp();
  const acc = useAccount();
  const user = acc.user!;
  const [name, setName] = useState(user.displayName);
  const [bio, setBio] = useState(user.bio);
  useEffect(() => {
    setName(user.displayName);
    setBio(user.bio);
  }, [user.displayName, user.bio]);

  const save = async (patch: Parameters<typeof account.updateProfile>[0], msg = "Saved") => {
    try {
      await account.updateProfile(patch);
      toast(msg, "success");
    } catch (e) {
      toast(e instanceof ApiError && e.isNetwork ? "You’re offline — try again when connected" : errText(e), "error");
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Account" title={<span className="flex items-center gap-3"><Avatar name={user.displayName} color={instrumentColor("__total")} size={48} />{user.displayName}</span>}>
        <Link className="btn" to={`/u/${user.username}`}>
          View public profile
        </Link>
        {user.role === "admin" && (
          <Link className="btn" to="/admin">
            Admin
          </Link>
        )}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Profile" desc={<>Signed in as <b>@{user.username}</b> · member since {new Date(user.createdAt * 1000).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</>}>
          <Field label="Display name">
            <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Bio" hint={`${bio.length}/280 — what you play, what you’re working on.`}>
            <textarea className="input min-h-[80px]" value={bio} maxLength={280} onChange={(e) => setBio(e.target.value)} />
          </Field>
          <button className="btn btn-primary" disabled={!name.trim() || (name === user.displayName && bio === user.bio)} onClick={() => void save({ displayName: name.trim(), bio })}>
            Save profile
          </button>
        </Section>

        <Section title="Privacy" desc="You choose who sees your practice.">
          <Toggle
            checked={user.isPublic}
            onChange={(v) => void save({ isPublic: v }, v ? "Profile is public" : "Profile is private")}
            label="Public profile"
            hint="Anyone can open your profile and see your statistics. When off, only you (and server admins) can."
          />
          <Toggle
            checked={user.showOnLeaderboard}
            onChange={(v) => void save({ showOnLeaderboard: v }, v ? "You’re on the leaderboard" : "Hidden from the leaderboard")}
            label="Appear on the leaderboard"
            hint="Ranks microphone-verified practice only; manual sessions never count."
          />
          <WhatIsShared />
        </Section>

        <SyncStatus />

        <Section title="Security">
          <PasswordForm />
          <div className="staff my-2" />
          <Devices />
        </Section>

        <Section title="Leave" desc="Sign out of this device, or remove your account from the server.">
          <div className="flex flex-wrap gap-2">
            <button
              className="btn"
              onClick={async () => {
                await account.logout();
                toast("Signed out. Your practice stays on this device.");
              }}
            >
              Sign out
            </button>
            <DeleteAccount />
          </div>
          <p className="text-xs text-[var(--text-dim)]">
            App preferences (theme, microphone, detection) are on the <Link className="underline" to="/settings">Settings</Link> page.
          </p>
        </Section>
      </div>
    </div>
  );
}

export default function Account() {
  const acc = useAccount();
  if (acc.status === "signed-in" && acc.user) return <AccountSettings />;
  return (
    <div>
      <PageHeader eyebrow="Account" title="Sign in to JamTime" />
      <SignIn />
    </div>
  );
}
