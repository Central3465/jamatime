import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { platformKind } from "../platform";
import type { SqlDriver } from "./driver";
import { openSqlJs } from "./drivers/sqljs";

/**
 * Picks the SQLite backend for the current platform. Native backends fall
 * back to the WASM build if they fail to open, so the app always works.
 */
export async function openDatabase(): Promise<SqlDriver> {
  const kind = platformKind();
  try {
    if (kind === "tauri") {
      const { openTauriSqlite } = await import("./drivers/tauri");
      return await openTauriSqlite();
    }
    if (kind === "capacitor") {
      const { openCapacitorSqlite } = await import("./drivers/capacitor");
      return await openCapacitorSqlite();
    }
  } catch (e) {
    console.warn(`[db] native SQLite unavailable on ${kind}, falling back to WASM`, e);
  }
  return openSqlJs({ wasmUrl: sqlWasmUrl, persistKey: "jamtime" });
}
