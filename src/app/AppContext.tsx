import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccountManager, type AccountState } from "../account/account";
import { YamnetClassifier } from "../audio/yamnet";
import { UNKNOWN_INSTRUMENT_COLOR } from "../core/instruments";
import { DEFAULT_SETTINGS, type AppSettings } from "../core/settings";
import type { Instrument, PracticeGoal } from "../core/types";
import { openDatabase } from "../db/open";
import { Store } from "../db/store";
import { deviceId, platformLabel } from "../platform";
import { LiveTracking, type LiveState } from "../tracking/live";

export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error" | "success";
}

interface AppContextValue {
  store: Store;
  live: LiveTracking;
  account: AccountManager;
  settings: AppSettings;
  instruments: Instrument[];
  goals: PracticeGoal[];
  /** Bumps whenever practice data changes; pages re-query on change. */
  dataVersion: number;
  invalidate: () => void;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  reloadInstruments: () => Promise<void>;
  reloadGoals: () => Promise<void>;
  instrumentName: (id: string | null) => string;
  instrumentColor: (id: string | null) => string;
  toast: (text: string, kind?: Toast["kind"]) => void;
  toasts: Toast[];
  resolvedTheme: "dark" | "light";
}

const Ctx = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside <AppProvider>");
  return v;
}

/** Subscribes to live tracking state (re-renders at most ~10×/s). */
export function useLive(): LiveState {
  const { live } = useApp();
  const [state, setState] = useState(live.state);
  useEffect(() => {
    let last = 0;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const unsub = live.subscribe((s) => {
      const now = performance.now();
      if (now - last > 100) {
        last = now;
        setState(s);
      } else if (!pending) {
        pending = setTimeout(() => {
          pending = null;
          last = performance.now();
          setState(live.state);
        }, 100);
      }
    });
    return () => {
      unsub();
      if (pending) clearTimeout(pending);
    };
  }, [live]);
  return state;
}

/** Subscribes to account / sync state. */
export function useAccount(): AccountState {
  const { account } = useApp();
  const [state, setState] = useState(account.state);
  useEffect(() => {
    setState(account.state);
    return account.subscribe(setState);
  }, [account]);
  return state;
}

function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const fn = () => setDark(mq.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, []);
  return dark;
}

interface Boot {
  store: Store;
  live: LiveTracking;
  account: AccountManager;
  settings: AppSettings;
  instruments: Instrument[];
  goals: PracticeGoal[];
}

/** Boot once per page load (StrictMode mounts effects twice in development). */
let bootPromise: Promise<Boot> | null = null;
function bootOnce(onSessionChanged: () => void): Promise<Boot> {
  bootPromise ??= (async () => {
    const driver = await openDatabase();
    const store = await Store.open(driver, { device: deviceId(), platform: platformLabel() });
    const [s, inst, g] = await Promise.all([store.getSettings(), store.listInstruments(), store.listGoals()]);
    const account = new AccountManager(store, { label: `JamTime ${platformLabel()}` });
    const live = new LiveTracking({
      store,
      classifier: new YamnetClassifier({ baseUrl: import.meta.env.BASE_URL }),
      settings: s,
      instruments: inst,
      device: deviceId(),
      platform: platformLabel(),
      onSessionChanged: () => {
        sessionListeners.forEach((f) => f());
        account.notifyChanged();
      },
    });
    // Close sessions left open by a crash/reload, and apply heartbeat retention.
    await live.tracker.recover();
    // Signed in: keep heartbeats the server hasn't received yet.
    await store.pruneHeartbeats(s.heartbeatRetentionDays, { keepUnsynced: account.signedIn });
    void account.start();
    return { store, live, account, settings: s, instruments: inst, goals: g };
  })();
  sessionListeners.add(onSessionChanged);
  return bootPromise;
}
const sessionListeners = new Set<() => void>();

export function AppProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [goals, setGoals] = useState<PracticeGoal[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const systemDark = useSystemDark();

  const invalidate = useCallback(() => setDataVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const b = await bootOnce(() => setDataVersion((v) => v + 1));
      if (cancelled) return;
      setSettings(b.settings);
      setInstruments(b.instruments);
      setGoals(b.goals);
      setBoot(b);
    })().catch((e) => {
      console.error(e);
      setBootError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // While practising, refresh dashboards every few seconds.
  useEffect(() => {
    if (!boot) return;
    let lastStatus = "";
    return boot.live.subscribe((s) => {
      if (s.tracker.status !== lastStatus) {
        lastStatus = s.tracker.status;
        invalidate();
      }
    });
  }, [boot, invalidate]);
  useEffect(() => {
    if (!boot) return;
    const t = setInterval(() => {
      if (boot.live.state.tracker.status === "playing") invalidate();
    }, 10000);
    return () => clearInterval(t);
  }, [boot, invalidate]);

  // Practice downloaded from the account (other devices, or a restore): refresh everything.
  useEffect(() => {
    if (!boot) return;
    return boot.account.onDataPulled(() => {
      void boot.store.listInstruments().then((inst) => {
        setInstruments(inst);
        boot.live.update(settings, inst);
        invalidate();
      });
    });
  }, [boot, settings, invalidate]);

  // Any local data change (edits, deletes, manual sessions) is queued for sync.
  useEffect(() => {
    if (boot && dataVersion > 0) boot.account.notifyChanged();
  }, [boot, dataVersion]);

  const resolvedTheme: "dark" | "light" = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolvedTheme === "dark" ? "#14110f" : "#f7f1e5");
  }, [resolvedTheme]);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3500);
  }, []);

  const value = useMemo<AppContextValue | null>(() => {
    if (!boot) return null;
    const byId = new Map(instruments.map((i) => [i.id, i]));
    return {
      store: boot.store,
      live: boot.live,
      account: boot.account,
      settings,
      instruments,
      goals,
      dataVersion,
      invalidate,
      toasts,
      toast,
      resolvedTheme,
      saveSettings: async (patch) => {
        const next = await boot.store.updateSettings(patch);
        setSettings(next);
        boot.live.update(next, instruments);
        invalidate();
      },
      reloadInstruments: async () => {
        const inst = await boot.store.listInstruments();
        setInstruments(inst);
        boot.live.update(settings, inst);
        invalidate();
      },
      reloadGoals: async () => {
        setGoals(await boot.store.listGoals());
        invalidate();
      },
      // "__total" is the pseudo-series used by single-series charts.
      instrumentName: (id) => (id === null ? "Unidentified" : id === "__total" ? "Practice" : (byId.get(id)?.name ?? id)),
      instrumentColor: (id) =>
        id === null ? UNKNOWN_INSTRUMENT_COLOR : id === "__total" ? "var(--accent)" : (byId.get(id)?.color ?? UNKNOWN_INSTRUMENT_COLOR),
    };
  }, [boot, settings, instruments, goals, dataVersion, invalidate, toasts, toast, resolvedTheme]);

  if (bootError) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <h1 className="font-display text-3xl">JamTime couldn’t open its database</h1>
          <p className="mt-3 text-[var(--text-dim)]">{bootError}</p>
        </div>
      </div>
    );
  }
  if (!value) {
    return (
      <div className="grid h-full place-items-center">
        <div className="font-display text-2xl tracking-tight opacity-70">JamTime</div>
      </div>
    );
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
