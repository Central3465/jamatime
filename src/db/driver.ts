/**
 * Platform-neutral SQLite access. The same SQL schema and queries run on:
 *  - web/PWA: sql.js (SQLite compiled to WASM), persisted to IndexedDB;
 *  - desktop (Tauri 2): native SQLite file via JamTime's Rust commands (rusqlite);
 *  - mobile (Capacitor): native SQLite via @capacitor-community/sqlite.
 *
 * Only positional `?` parameters are used so every backend accepts them.
 */
export type SqlValue = string | number | null | Uint8Array;

export interface SqlExecutor {
  execute(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  select<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
}

export interface SqlDriver extends SqlExecutor {
  readonly kind: "sqljs" | "tauri" | "capacitor";
  /** Human-readable description of where data lives (shown in Settings). */
  readonly location: string;
  /**
   * Runs `fn` inside BEGIN/COMMIT, rolling back on error. Calls are
   * serialised, so at most one transaction is open at a time.
   */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  /** Raw database bytes for backups, where the backend supports it. */
  exportBytes?(): Promise<Uint8Array>;
  /** Replace the whole database (restore from backup), where supported. */
  importBytes?(bytes: Uint8Array): Promise<void>;
  /** Make sure pending writes are durable (no-op for natively persisted backends). */
  flush(): Promise<void>;
  close(): Promise<void>;
}

/** Simple promise mutex used by drivers to serialise transactions. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
