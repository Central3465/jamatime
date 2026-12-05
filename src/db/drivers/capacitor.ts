import { CapacitorSQLite, SQLiteConnection } from "@capacitor-community/sqlite";
import { Mutex, type SqlDriver, type SqlExecutor, type SqlValue } from "../driver";

/**
 * Mobile driver: native SQLite through @capacitor-community/sqlite
 * (Android: android.database.sqlite, iOS: SQLite3 C API). The database file
 * lives in the app's private storage.
 */
export async function openCapacitorSqlite(): Promise<SqlDriver> {
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  const NAME = "jamtime";
  const consistent = (await sqlite.checkConnectionsConsistency()).result;
  const exists = (await sqlite.isConnection(NAME, false)).result;
  const db =
    consistent && exists
      ? await sqlite.retrieveConnection(NAME, false)
      : await sqlite.createConnection(NAME, false, "no-encryption", 1, false);
  await db.open();
  await db.execute("PRAGMA foreign_keys = ON;", false);

  const mutex = new Mutex();
  const exec: SqlExecutor = {
    execute: async (sql, params: SqlValue[] = []) => {
      const r = await db.run(sql, params, false);
      return { changes: r.changes?.changes ?? 0 };
    },
    select: async <T,>(sql: string, params: SqlValue[] = []) => ((await db.query(sql, params)).values ?? []) as T[],
  };
  return {
    kind: "capacitor",
    location: "App-private SQLite database (jamtimeSQLite.db)",
    execute: (sql, params) => mutex.run(() => exec.execute(sql, params)),
    select: (sql, params) => mutex.run(() => exec.select(sql, params)),
    transaction: (fn) =>
      mutex.run(async () => {
        await db.beginTransaction();
        try {
          const r = await fn(exec);
          await db.commitTransaction();
          return r;
        } catch (e) {
          await db.rollbackTransaction();
          throw e;
        }
      }),
    flush: async () => undefined,
    close: () => mutex.run(async () => {
      await sqlite.closeConnection(NAME, false);
    }),
  };
}
