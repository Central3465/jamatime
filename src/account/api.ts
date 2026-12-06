import {
  API_PREFIX,
  type AdminAuditEntry,
  type AdminHeartbeatPage,
  type AdminOverview,
  type AdminUserDetail,
  type AdminUserRow,
  type AuthResponse,
  type HeartbeatPage,
  type Leaderboard,
  type LeaderboardPeriod,
  type Me,
  type Profile,
  type ProfilePatch,
  type SessionPage,
  type SyncInstrument,
  type SyncPullResponse,
  type SyncSession,
  type SyncRequest,
  type SyncResponse,
  type TokenInfo,
} from "../core/api";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
  /** No response at all: offline, DNS, CORS, server down. */
  get isNetwork() {
    return this.status === 0;
  }
}

/**
 * Thin typed client for the JamTime server. `baseUrl` is the server origin
 * ("" = same origin as the web app, which is how the bundled server and the
 * Vite dev proxy serve it).
 */
export class ApiClient {
  constructor(
    public baseUrl: string,
    public token: string | null = null,
    private readonly timeoutMs = 20000,
  ) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl.replace(/\/+$/, "")}${API_PREFIX}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ApiError(0, ctrl.signal.aborted ? "The server took too long to answer" : "Can't reach the JamTime server", "network");
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      if (!res.ok) throw new ApiError(res.status, `Server error (${res.status})`);
      throw new ApiError(res.status, "The server sent something that isn't JSON — is the server address right?", "bad_response");
    }
    if (!res.ok) {
      const err = data as { error?: string; code?: string } | null;
      throw new ApiError(res.status, err?.error ?? `Request failed (${res.status})`, err?.code);
    }
    return data as T;
  }

  // auth & account
  register = (b: { username: string; password: string; displayName?: string; timezone?: string; label?: string }) =>
    this.request<AuthResponse>("POST", "/auth/register", b);
  login = (b: { username: string; password: string; label?: string }) => this.request<AuthResponse>("POST", "/auth/login", b);
  logout = () => this.request<{ ok: true }>("POST", "/auth/logout");
  me = () => this.request<Me>("GET", "/me");
  updateMe = (patch: ProfilePatch) => this.request<Me>("PATCH", "/me", patch);
  changePassword = (currentPassword: string, newPassword: string) => this.request<{ ok: true }>("POST", "/me/password", { currentPassword, newPassword });
  tokens = () => this.request<TokenInfo[]>("GET", "/me/tokens");
  revokeToken = (id: string) => this.request<{ ok: true }>("DELETE", `/me/tokens/${encodeURIComponent(id)}`);
  deleteAccount = (password: string) => this.request<{ ok: true }>("DELETE", "/me", { password });
  serverConfig = () => this.request<{ registrationOpen: boolean }>("GET", "/config");

  // data
  sync = (batch: SyncRequest) => this.request<SyncResponse>("POST", "/sync", batch);
  pull = (since: number) => this.request<SyncPullResponse>("GET", `/sync?since=${since}`);
  myInstruments = () => this.request<SyncInstrument[]>("GET", "/me/instruments");
  mySessions = (q: { from?: number; to?: number; instrument?: string; limit?: number; before?: string; deleted?: boolean } = {}) =>
    this.request<SessionPage>("GET", `/me/sessions?${query({ ...q, deleted: q.deleted ? 1 : undefined })}`);
  mySession = (id: string) => this.request<SyncSession>("GET", `/me/sessions/${encodeURIComponent(id)}`);
  myHeartbeats = (q: { from?: number; to?: number; session?: string; limit?: number; after?: string } = {}) =>
    this.request<HeartbeatPage>("GET", `/me/heartbeats?${query(q)}`);
  leaderboard = (period: LeaderboardPeriod, instrumentId: string | null) =>
    this.request<Leaderboard>("GET", `/leaderboard?period=${period}${instrumentId ? `&instrument=${encodeURIComponent(instrumentId)}` : ""}`);
  profile = (username: string) => this.request<Profile>("GET", `/users/${encodeURIComponent(username)}`);

  // admin
  adminOverview = () => this.request<AdminOverview>("GET", "/admin/overview");
  adminUsers = (q: string, filter: string, sort: string) =>
    this.request<AdminUserRow[]>("GET", `/admin/users?q=${encodeURIComponent(q)}&filter=${filter}&sort=${sort}`);
  adminUser = (id: string) => this.request<AdminUserDetail>("GET", `/admin/users/${id}`);
  adminHeartbeats = (id: string, q: { from?: number; to?: number; session?: string; before?: string; limit?: number }) =>
    this.request<AdminHeartbeatPage>("GET", `/admin/users/${id}/heartbeats?${query(q)}`);
  adminBan = (id: string, reason: string) => this.request<AdminUserRow>("POST", `/admin/users/${id}/ban`, { reason });
  adminUnban = (id: string, reason = "") => this.request<AdminUserRow>("POST", `/admin/users/${id}/unban`, { reason });
  adminPatch = (id: string, patch: { leaderboardHidden?: boolean; role?: "admin" | "user"; reason?: string }) =>
    this.request<AdminUserRow>("PATCH", `/admin/users/${id}`, patch);
  adminVoid = (id: string, sessionId: string, voided: boolean, reason = "") =>
    this.request<{ ok: true }>("POST", `/admin/users/${id}/sessions/${encodeURIComponent(sessionId)}/${voided ? "void" : "unvoid"}`, { reason });
  adminRecompute = (id: string) => this.request<{ ok: true; changed: number }>("POST", `/admin/users/${id}/recompute`);
  adminAudit = (userId?: string) => this.request<AdminAuditEntry[]>("GET", `/admin/audit${userId ? `?user=${userId}` : ""}`);
}

function query(q: Record<string, string | number | undefined>): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  return p;
}
