import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { createApp } from "./app";
import { databasePath, openDb } from "./db";

/**
 * JamTime server: accounts, sync, leaderboard and the admin API on top of a
 * single SQLite file, plus (optionally) the built web app from dist/.
 *
 *   PORT / JAMTIME_PORT=8787     listen port (Railway sets PORT)
 *   DATABASE_URL=file:/data/jamtime.sqlite   the SQLite file (see databasePath in db.ts)
 *   JAMTIME_DB=data/jamtime.sqlite           older name, used when DATABASE_URL is unset
 *   JAMTIME_ADMINS=alice,bob     usernames promoted to admin (at sign-up and at every start)
 *   JAMTIME_REGISTRATION=closed  disable sign-ups
 *   JAMTIME_CORS_ORIGINS=https://a.example,https://b.example   (default *)
 *   JAMTIME_STATIC=dist          serve the built app ("" to disable)
 */
const env = process.env;
const port = Number(env.JAMTIME_PORT ?? env.PORT ?? 8787);
const dbPath = databasePath(env);
const admins = (env.JAMTIME_ADMINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const db = openDb(dbPath);
for (const name of admins) {
  const r = db.prepare(`UPDATE users SET role = 'admin' WHERE username = ? AND role <> 'admin' AND banned_at IS NULL`).run(name);
  if (r.changes) console.log(`[jamtime] promoted ${name} to admin`);
}

const api = createApp({
  db,
  admins,
  registrationOpen: env.JAMTIME_REGISTRATION !== "closed",
  corsOrigins: env.JAMTIME_CORS_ORIGINS ? env.JAMTIME_CORS_ORIGINS.split(",").map((s) => s.trim()) : "*",
});

const root = new Hono();
root.route("/", api);
const staticDir = env.JAMTIME_STATIC ?? "dist";
if (staticDir && existsSync(resolve(staticDir, "index.html"))) {
  root.use("/*", serveStatic({ root: staticDir }));
  root.get("*", serveStatic({ path: `${staticDir}/index.html` }));
  console.log(`[jamtime] serving web app from ${resolve(staticDir)}`);
}

const server = serve({ fetch: root.fetch, port }, (info) => {
  console.log(`[jamtime] API listening on port ${info.port} (/api/v1) — database ${dbPath}`);
});

const shutdown = () => {
  server.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
