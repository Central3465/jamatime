import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import { Mutex, type SqlDriver, type SqlExecutor, type SqlValue } from "../driver";

/**
 * sql.js driver. The database lives in memory and is snapshotted to
 * IndexedDB (debounced after each write and on page hide). Without
 * IndexedDB (Node tests) it is purely in-memory.
 */
export interface SqlJsOptions {
  /** URL of sql-wasm.wasm (browser). Node resolves it automatically. */
  wasmUrl?: string;
  /** IndexedDB database name; omit for in-memory only. */
  persistKey?: string;
  saveDebounceMs?: number;
}

const IDB_STORE = "files";

function idbOpen(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<Uint8Array | undefined> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result as Uint8Array | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db: IDBDatabase, key: string, value: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

export async function openSqlJs(opts: SqlJsOptions = {}): Promise<SqlDriver> {
  sqlJsPromise ??= initSqlJs(opts.wasmUrl ? { locateFile: () => opts.wasmUrl! } : undefined);
  const SQL = await sqlJsPromise;

  let idb: IDBDatabase | null = null;
  let initial: Uint8Array | undefined;
  if (opts.persistKey && typeof indexedDB !== "undefined") {
    idb = await idbOpen(opts.persistKey);
    initial = await idbGet(idb, "main.sqlite");
  }
  let db: Database = new SQL.Database(initial);
  db.exec("PRAGMA foreign_keys = ON;");

  const mutex = new Mutex();
  let dirty = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const save = async () => {
    if (!idb || !dirty) return;
    dirty = false;
    const bytes = db.export();
    // export() re-opens the connection internally, which resets pragmas.
    db.exec("PRAGMA foreign_keys = ON;");
    await idbPut(idb, "main.sqlite", bytes);
  };
  const scheduleSave = () => {
    dirty = true;
    if (!idb) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void mutex.run(save), opts.saveDebounceMs ?? 400);
  };
  if (idb && typeof window !== "undefined") {
    const flushNow = () => void mutex.run(save);
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushNow();
    });
  }

  const select = async <T,>(sql: string, params: SqlValue[] = []): Promise<T[]> => {
    const stmt = db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      return rows;
    } finally {
      stmt.free();
    }
  };
  const execute = async (sql: string, params: SqlValue[] = []) => {
    db.run(sql, params);
    const changes = db.getRowsModified();
    scheduleSave();
    return { changes };
  };
  const executor: SqlExecutor = { select, execute };

  return {
    kind: "sqljs",
    location: idb ? `IndexedDB "${opts.persistKey}" (this browser profile)` : "in-memory",
    select: (sql, params) => mutex.run(() => select(sql, params)),
    execute: (sql, params) => mutex.run(() => execute(sql, params)),
    transaction: (fn) =>
      mutex.run(async () => {
        db.exec("BEGIN");
        try {
          const result = await fn(executor);
          db.exec("COMMIT");
          scheduleSave();
          return result;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      }),
    exportBytes: () =>
      mutex.run(async () => {
        const bytes = db.export();
        db.exec("PRAGMA foreign_keys = ON;");
        return bytes;
      }),
    importBytes: (bytes) =>
      mutex.run(async () => {
        const next = new SQL.Database(bytes);
        next.exec("PRAGMA foreign_keys = ON;");
        const check = next.exec("PRAGMA integrity_check");
        if (String(check[0]?.values[0]?.[0]) !== "ok") {
          next.close();
          throw new Error("Backup file failed SQLite integrity check");
        }
        db.close();
        db = next;
        dirty = true;
        await save();
      }),
    flush: () => mutex.run(save),
    close: () =>
      mutex.run(async () => {
        await save();
        db.close();
      }),
  };
}
