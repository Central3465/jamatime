import { resolve } from "node:path";
import { openDb } from "./db";
import { recomputeAll } from "./verify";

/**
 * Admin command line for the shared database:
 *   npm run server:cli -- promote <username>
 *   npm run server:cli -- demote <username>
 *   npm run server:cli -- unban <username>
 *   npm run server:cli -- users
 *   npm run server:cli -- recompute [username]
 */
const [cmd, arg] = process.argv.slice(2);
const db = openDb(resolve(process.env.JAMTIME_DB ?? "data/jamtime.sqlite"));

function user(name: string | undefined) {
  if (!name) throw new Error("username required");
  const u = db.prepare(`SELECT id, username FROM users WHERE username = ?`).get(name) as { id: string; username: string } | undefined;
  if (!u) throw new Error(`no user called ${name}`);
  return u;
}

try {
  switch (cmd) {
    case "promote":
    case "demote": {
      const u = user(arg);
      db.prepare(`UPDATE users SET role = ? WHERE id = ?`).run(cmd === "promote" ? "admin" : "user", u.id);
      console.log(`${u.username} is now ${cmd === "promote" ? "an admin" : "a regular user"}`);
      break;
    }
    case "unban": {
      const u = user(arg);
      db.prepare(`UPDATE users SET banned_at = NULL, ban_reason = NULL, banned_by = NULL WHERE id = ?`).run(u.id);
      console.log(`${u.username} unbanned`);
      break;
    }
    case "users": {
      console.table(db.prepare(`SELECT username, display_name, role, banned_at IS NOT NULL AS banned, datetime(created_at, 'unixepoch') AS created FROM users ORDER BY created_at`).all());
      break;
    }
    case "recompute": {
      const ids = arg ? [user(arg).id] : (db.prepare(`SELECT id FROM users`).all() as { id: string }[]).map((r) => r.id);
      let n = 0;
      for (const id of ids) n += recomputeAll(db, id);
      console.log(`recomputed verified time for ${ids.length} account(s); ${n} heartbeats changed`);
      break;
    }
    default:
      console.log("usage: server:cli <promote|demote|unban> <username> | users | recompute [username]");
      process.exitCode = 1;
  }
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
  process.exitCode = 1;
} finally {
  db.close();
}
