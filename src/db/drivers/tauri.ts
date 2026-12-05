import { invoke } from "@tauri-apps/api/core";
import { Mutex, type SqlDriver, type SqlExecutor, type SqlValue } from "../driver";

/**
 * Desktop driver: a native SQLite file managed by JamTime's Rust commands
 * (src-tauri/src/db.rs, rusqlite with a single serialised connection).
 * A single connection matters: BEGIN/COMMIT issued from JS must land on the
 * same connection, which pooled SQL plugins cannot guarantee.
 */
const toJson = (params: SqlValue[] = []) => params.map((p) => (p instanceof Uint8Array ? Array.from(p) : p));

export async function openTauriSqlite(): Promise<SqlDriver> {
  const location = await invoke<string>("db_open");
  const mutex = new Mutex();
  const exec: SqlExecutor = {
    execute: async (sql, params) => ({ changes: await invoke<number>("db_execute", { sql, params: toJson(params) }) }),
    select: async <T,>(sql: string, params?: SqlValue[]) => invoke<T[]>("db_select", { sql, params: toJson(params) }),
  };
  return {
    kind: "tauri",
    location,
    execute: (sql, params) => mutex.run(() => exec.execute(sql, params)),
    select: (sql, params) => mutex.run(() => exec.select(sql, params)),
    transaction: (fn) =>
      mutex.run(async () => {
        await exec.execute("BEGIN IMMEDIATE");
        try {
          const r = await fn(exec);
          await exec.execute("COMMIT");
          return r;
        } catch (e) {
          await exec.execute("ROLLBACK");
          throw e;
        }
      }),
    exportBytes: () => mutex.run(async () => new Uint8Array(await invoke<number[]>("db_export"))),
    flush: async () => undefined,
    close: async () => undefined,
  };
}
