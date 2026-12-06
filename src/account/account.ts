import type { Me } from "../core/api";
import { SYNC_LIMITS } from "../core/api";
import type { Store } from "../db/store";
import { ApiClient, ApiError } from "./api";

/**
 * JamTime account. Practice is tracked and stored on the device first (so it
 * works offline); when signed in, a background sync uploads heartbeats and
 * session summaries (never audio, never notes) to the JamTime server, and
 * downloads what other devices uploaded, so the server's database holds the
 * account's whole history and any device can restore it.
 *
 * Credentials (a bearer token) live in localStorage, separate from the
 * practice database so they're never included in backups/exports.
 */
export type AccountStatus = "signed-out" | "signed-in" | "expired" | "banned";
export type SyncState = "idle" | "syncing" | "offline" | "error";

export interface AccountState {
  serverUrl: string;
  status: AccountStatus;
  user: Me | null;
  /** Shown when the server refused us (ban reason, expiry). */
  message: string | null;
  sync: {
    state: SyncState;
    lastSyncAt: number | null;
    lastError: string | null;
    pending: { sessions: number; heartbeats: number };
  };
}

interface Persisted {
  serverUrl: string;
  token: string | null;
  user: Me | null;
  lastSyncAt: number | null;
  /** Account the local database was last uploaded to. */
  linkedUserId: string | null;
  /** Server change number this device has downloaded up to (GET /sync). */
  pullCursor: number;
}

const KEY = "jamtime.account.v1";
const AUTO_SYNC_MS = 60_000;
const MAX_BATCHES_PER_SYNC = 25;
const MAX_PULLS_PER_SYNC = 50;

export function defaultServerUrl(): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_JAMTIME_SERVER ?? "";
}

export class AccountManager {
  readonly api: ApiClient;
  private persisted: Persisted;
  private listeners = new Set<(s: AccountState) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private syncing: Promise<void> | null = null;
  state: AccountState;

  constructor(
    private readonly store: Store,
    private readonly opts: { label: string; storage?: Storage | null } = { label: "JamTime" },
  ) {
    const storage = opts.storage === undefined ? (typeof localStorage !== "undefined" ? localStorage : null) : opts.storage;
    this.storage = storage;
    let p: Persisted = { serverUrl: defaultServerUrl(), token: null, user: null, lastSyncAt: null, linkedUserId: null, pullCursor: 0 };
    try {
      const raw = storage?.getItem(KEY);
      if (raw) p = { ...p, ...JSON.parse(raw) };
    } catch {
      /* corrupt entry: start signed out */
    }
    this.persisted = p;
    this.api = new ApiClient(p.serverUrl, p.token);
    this.state = {
      serverUrl: p.serverUrl,
      status: p.token && p.user ? "signed-in" : "signed-out",
      user: p.user,
      message: null,
      sync: { state: "idle", lastSyncAt: p.lastSyncAt, lastError: null, pending: { sessions: 0, heartbeats: 0 } },
    };
  }
  private readonly storage: Storage | null;

  get signedIn() {
    return this.state.status === "signed-in";
  }
  get isAdmin() {
    return this.signedIn && this.state.user?.role === "admin";
  }

  private pulledListeners = new Set<() => void>();
  /** Called after a sync downloaded changes into the local database. */
  onDataPulled(fn: () => void): () => void {
    this.pulledListeners.add(fn);
    return () => this.pulledListeners.delete(fn);
  }

  subscribe(fn: (s: AccountState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<AccountState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((f) => f(this.state));
  }
  private setSync(patch: Partial<AccountState["sync"]>) {
    this.set({ sync: { ...this.state.sync, ...patch } });
  }
  private save(patch: Partial<Persisted>) {
    this.persisted = { ...this.persisted, ...patch };
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.persisted));
    } catch {
      /* storage full / disabled: session-only sign-in */
    }
  }

  /** Starts background sync and refreshes the profile. Safe to call once at boot. */
  async start(): Promise<void> {
    await this.refreshPending();
    if (!this.signedIn) return;
    this.timer ??= setInterval(() => void this.sync(), AUTO_SYNC_MS);
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onOnline);
      document.addEventListener("visibilitychange", this.onVisible);
    }
    void this.refreshMe().then(() => this.sync());
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onOnline);
      document.removeEventListener("visibilitychange", this.onVisible);
    }
  }

  private onOnline = () => void this.sync();
  private onVisible = () => {
    if (document.visibilityState === "visible") void this.sync();
    // Leaving the app: push whatever is pending while we still can.
    else void this.sync();
  };

  /** Call when local practice data changed; syncs a few seconds later. */
  notifyChanged() {
    if (!this.signedIn) return;
    if (this.soon) clearTimeout(this.soon);
    this.soon = setTimeout(() => void this.sync(), 4000);
  }

  setServerUrl(url: string) {
    const clean = url.trim().replace(/\/+$/, "");
    if (clean && !/^https?:\/\/[^\s/]+/i.test(clean)) throw new Error("Server address must start with http:// or https://");
    this.api.baseUrl = clean;
    this.save({ serverUrl: clean });
    this.set({ serverUrl: clean });
  }

  async register(username: string, password: string, displayName?: string) {
    const r = await this.api.register({ username, password, displayName, timezone: tz(), label: this.opts.label });
    await this.adopt(r.token, r.user);
  }

  async login(username: string, password: string) {
    try {
      const r = await this.api.login({ username, password, label: this.opts.label });
      await this.adopt(r.token, r.user);
    } catch (e) {
      if (e instanceof ApiError && e.code === "banned") this.set({ status: "banned", message: e.message });
      throw e;
    }
  }

  private async adopt(token: string, user: Me) {
    this.api.token = token;
    // A different account than this device last uploaded to: upload everything to it, and download all of its history.
    const same = this.persisted.linkedUserId === user.id;
    if (!same) await this.store.markAllUnsynced();
    this.save({ token, user, linkedUserId: user.id, lastSyncAt: same ? this.persisted.lastSyncAt : null, pullCursor: same ? (this.persisted.pullCursor ?? 0) : 0 });
    this.set({ status: "signed-in", user, message: null });
    this.setSync({ lastSyncAt: this.persisted.lastSyncAt, lastError: null });
    if (user.timezone !== tz() && user.timezone === "UTC") void this.updateProfile({ timezone: tz() }).catch(() => undefined);
    await this.start();
  }

  async logout() {
    try {
      if (this.api.token) await this.api.logout();
    } catch {
      /* offline or already revoked: forget the token locally anyway */
    }
    this.clearSession("signed-out", null);
  }

  private clearSession(status: AccountStatus, message: string | null) {
    this.stop();
    this.api.token = null;
    this.save({ token: null, user: status === "signed-out" ? null : this.persisted.user });
    this.set({ status, message, user: status === "signed-out" ? null : this.state.user });
    this.setSync({ state: "idle" });
  }

  private handleAuthError(e: unknown): boolean {
    if (!(e instanceof ApiError)) return false;
    if (e.status === 401) {
      this.clearSession("expired", e.message);
      return true;
    }
    if (e.code === "banned") {
      this.clearSession("banned", e.message);
      return true;
    }
    return false;
  }

  async refreshMe(): Promise<void> {
    if (!this.api.token) return;
    try {
      const user = await this.api.me();
      this.save({ user });
      this.set({ user, status: "signed-in", message: null });
    } catch (e) {
      if (!this.handleAuthError(e) && !(e instanceof ApiError && e.isNetwork)) throw e;
    }
  }

  async updateProfile(patch: Parameters<ApiClient["updateMe"]>[0]) {
    try {
      const user = await this.api.updateMe(patch);
      this.save({ user });
      this.set({ user });
      return user;
    } catch (e) {
      this.handleAuthError(e);
      throw e;
    }
  }

  async deleteAccount(password: string) {
    await this.api.deleteAccount(password);
    this.save({ linkedUserId: null, lastSyncAt: null, pullCursor: 0 });
    this.clearSession("signed-out", null);
  }

  async refreshPending() {
    this.setSync({ pending: await this.store.pendingSync() });
  }

  /** Uploads pending changes in batches. Concurrent calls share one run. */
  sync(): Promise<void> {
    if (!this.signedIn || !this.api.token) return Promise.resolve();
    this.syncing ??= this.runSync().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async runSync() {
    this.setSync({ state: "syncing", lastError: null });
    try {
      for (let i = 0; i < MAX_BATCHES_PER_SYNC; i++) {
        const batch = await this.store.syncBatch({ heartbeats: 2000, sessions: Math.min(200, SYNC_LIMITS.sessions) });
        if (!batch.instruments.length && !batch.sessions.length && !batch.heartbeats.length) break;
        const res = await this.api.sync(batch);
        if (res.rejected.length) console.warn("[jamtime] server rejected some records", res.rejected.slice(0, 10));
        // Rejected items are marked too: re-sending an invalid record would never succeed.
        await this.store.markSynced(batch);
        if (batch.heartbeats.length < 2000 && batch.sessions.length < 200) break;
      }
      await this.pull();
      const now = Date.now() / 1000;
      this.save({ lastSyncAt: now });
      this.setSync({ state: "idle", lastSyncAt: now });
    } catch (e) {
      if (this.handleAuthError(e)) return;
      const offline = e instanceof ApiError && e.isNetwork;
      this.setSync({ state: offline ? "offline" : "error", lastError: e instanceof Error ? e.message : String(e) });
    } finally {
      await this.refreshPending().catch(() => undefined);
    }
  }

  /** Downloads and merges what changed on the server since the last pull. */
  private async pull() {
    let changed = false;
    for (let i = 0; i < MAX_PULLS_PER_SYNC; i++) {
      const since = this.persisted.pullCursor ?? 0;
      const res = await this.api.pull(since);
      const n = await this.store.applyRemote(res);
      if (n.instruments || n.sessions || n.heartbeats) changed = true;
      this.save({ pullCursor: res.cursor });
      if (!res.more || res.cursor <= since) break;
    }
    if (changed) this.pulledListeners.forEach((f) => f());
  }
}

function tz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
