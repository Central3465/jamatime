/** Runtime platform detection. JamTime is one web codebase hosted in three shells. */
export type PlatformKind = "web" | "tauri" | "capacitor";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    Capacitor?: { isNativePlatform(): boolean; getPlatform(): string };
  }
}

export function platformKind(): PlatformKind {
  if (typeof window === "undefined") return "web";
  if (window.__TAURI_INTERNALS__) return "tauri";
  if (window.Capacitor?.isNativePlatform()) return "capacitor";
  return "web";
}

/** Short human-readable platform label stored on sessions/heartbeats. */
export function platformLabel(): string {
  const kind = platformKind();
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua)
    ? "android"
    : /iPhone|iPad|iPod/i.test(ua)
      ? "ios"
      : /Mac OS X/i.test(ua)
        ? "macos"
        : /Windows/i.test(ua)
          ? "windows"
          : /Linux/i.test(ua)
            ? "linux"
            : "unknown";
  if (kind === "capacitor") return `${window.Capacitor!.getPlatform()}-app`;
  return kind === "tauri" ? `${os}-desktop` : `${os}-web`;
}

/** A stable, random, local-only device id (never derived from hardware). */
export function deviceId(): string {
  const KEY = "jamtime.deviceId";
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = `dev-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return "dev-ephemeral";
  }
}
