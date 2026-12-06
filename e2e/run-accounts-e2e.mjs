// End-to-end test of accounts, sync, leaderboard, profiles and moderation:
// the real JamTime server (SQLite) serves the built web app; Chromium plays a
// WAV file as a fake microphone, so the practice that reaches the leaderboard
// was genuinely detected by the in-browser pipeline.
//
//   npm run build && npm run e2e:accounts
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const clip = resolve("eval/data/clips/switch-flute-piano-flute.wav");
if (!existsSync(clip)) throw new Error(`Missing ${clip}: run eval/build-clips.mjs first`);
if (!existsSync("dist/index.html")) throw new Error("Run `npm run build` first");
const shots = "e2e/screenshots";
mkdirSync(shots, { recursive: true });

const PORT = 4188;
const dbDir = mkdtempSync(join(tmpdir(), "jamtime-e2e-"));
const server = spawn("npx", ["tsx", "server/index.ts"], {
  stdio: ["ignore", "pipe", "inherit"],
  detached: true,
  env: { ...process.env, JAMTIME_PORT: String(PORT), JAMTIME_DB: join(dbDir, "jamtime.sqlite"), JAMTIME_ADMINS: "conductor", JAMTIME_STATIC: "dist" },
});
const kill = () => {
  try {
    process.kill(-server.pid);
  } catch {
    /* gone */
  }
};
process.on("exit", kill);
await new Promise((res, rej) => {
  server.stdout.on("data", (d) => String(d).includes("API on") && res());
  server.on("exit", (c) => rej(new Error(`server exited ${c}`)));
});
const base = `http://localhost:${PORT}/`;
const api = async (method, path, body, token) => {
  const r = await fetch(`${base}api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json() };
};

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${clip}`, "--autoplay-policy=no-user-gesture-required"],
});
const BENIGN = /XNNPACK|inference_feedback|ERR_CACHE_WRITE_FAILURE|wasm streaming compile failed|falling back to ArrayBuffer|status of 40[13]/;
const errors = [];
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: "dark", permissions: ["microphone"], ...opts });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !BENIGN.test(m.text()) && errors.push(m.text()));
  return page;
}

/** A scripted "cheater": 2.5 h of perfectly regular, constant heartbeats pushed straight at the API. */
async function seedScriptedUser() {
  const r = await api("POST", "/auth/register", { username: "rowan", password: "rowan-password", displayName: "Rowan Pike" });
  const token = r.json.token;
  const sessionId = randomUUID();
  const start = Date.now() / 1000 - 3 * 3600;
  const heartbeats = [];
  for (let t = 0; t <= 9000; t += 5) {
    heartbeats.push({
      id: randomUUID(), sessionId, time: start + t, instrumentId: "guitar", confidence: 0.5, status: "playing", source: "auto",
      detector: "yamnet-mediapipe/1", device: "script", platform: "web", levelDb: -30, fieldsHash: randomBytes(8).toString("hex"),
    });
  }
  const session = {
    id: sessionId, primaryInstrumentId: "guitar", startedAt: start, endedAt: start + 9000, durationSeconds: 9000, avgConfidence: 0.5, source: "auto",
    status: "completed", edited: false, device: "script", platform: "web", createdAt: start, updatedAt: start + 9000, deletedAt: null,
    segments: [{ id: randomUUID(), instrumentId: "guitar", startedAt: start, endedAt: start + 9000, durationSeconds: 9000, source: "auto" }],
  };
  const s = await api("POST", "/sync", { instruments: [], sessions: [session], heartbeats }, token);
  return s.json;
}

try {
  // ---------------------------------------------------------------- musician
  const page = await newPage();
  await page.goto(`${base}#/account`);
  await page.getByRole("button", { name: "Create account" }).first().click();
  await page.getByLabel("Username").fill("maya");
  await page.getByLabel("Display name").fill("Maya Chen");
  await page.getByLabel("Password").fill("flute-and-piano");
  await page.screenshot({ path: `${shots}/20-register.png` });
  await page.locator("form").getByRole("button", { name: "Create account" }).last().click();
  await page.getByText("Signed in as").waitFor({ timeout: 10000 });
  check("registers from the app", true);
  check("header shows the signed-in musician", (await page.getByTestId("account-chip").getAttribute("aria-label")).includes("Maya Chen"));

  await page.goto(`${base}#/live`);
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.waitForFunction(() => /Playing Flute/.test(document.querySelector('[data-testid="live-headline"]')?.textContent ?? ""), null, { timeout: 40000 });
  await page.waitForTimeout(75000); // flute → piano → flute in the clip; the leaderboard lists ≥ 1 min
  await page.getByRole("button", { name: "Stop microphone" }).click();
  await page.getByTestId("mic-pill").filter({ hasText: "Mic off" }).waitFor({ timeout: 10000 });
  check("practised with the fake microphone", true);

  await page.goto(`${base}#/account`);
  await page.getByRole("button", { name: "Sync now" }).click();
  await page.getByTestId("sync-state").filter({ hasText: "Up to date" }).waitFor({ timeout: 15000 });
  check("sync uploads everything", true, await page.getByTestId("sync-state").innerText());
  await page.screenshot({ path: `${shots}/21-account-settings.png`, fullPage: true });

  await page.goto(`${base}#/leaderboard`);
  const mayaRow = page.getByTestId("leaderboard-row").filter({ hasText: "Maya Chen" });
  await mayaRow.waitFor({ timeout: 10000 });
  const mayaText = (await mayaRow.innerText()).replace(/\s+/g, " ");
  check("detected practice reaches the leaderboard", /\d+s|\d+m/.test(mayaText), mayaText);

  // A scripted account shows up too — until an admin looks at it.
  const seeded = await seedScriptedUser();
  check("scripted account synced", seeded.heartbeatsInserted > 1000, `${seeded.heartbeatsInserted} heartbeats`);
  await page.reload();
  await page.getByTestId("leaderboard-row").filter({ hasText: "Rowan Pike" }).waitFor({ timeout: 10000 });
  check("scripted account ranks before moderation", true);
  await page.screenshot({ path: `${shots}/22-leaderboard.png` });

  await page.goto(`${base}#/u/maya`);
  await page.getByText("Mic-verified").waitFor({ timeout: 10000 });
  await page.getByText("The last 30 days").waitFor();
  check("profile shows statistics", true);
  await page.screenshot({ path: `${shots}/23-profile.png`, fullPage: true });

  // Profile edits and privacy
  await page.goto(`${base}#/account`);
  await page.getByLabel("Bio").fill("Flute first, piano on Sundays.");
  await page.getByRole("button", { name: "Save profile" }).click();
  await page.getByText("Saved").first().waitFor({ timeout: 5000 });
  await page.getByRole("switch", { name: "Public profile" }).click();
  await page.getByText("Profile is private").waitFor({ timeout: 5000 });
  const anon = await newPage();
  await anon.goto(`${base}#/u/maya`);
  await anon.getByText("This profile is private").waitFor({ timeout: 10000 });
  check("private profiles hide statistics from others", true);
  await page.getByRole("switch", { name: "Public profile" }).click();
  await page.getByText("Profile is public").waitFor({ timeout: 5000 });
  await anon.reload();
  await anon.getByText("Flute first, piano on Sundays.").waitFor({ timeout: 10000 });
  check("bio appears on the public profile", true);

  // ------------------------------------------------------------------- admin
  const admin = await newPage();
  await admin.goto(`${base}#/account`);
  await admin.getByRole("button", { name: "Create account" }).first().click();
  await admin.getByLabel("Username").fill("conductor");
  await admin.getByLabel("Password").fill("baton-baton-baton");
  await admin.locator("form").getByRole("button", { name: "Create account" }).last().click();
  await admin.getByText("Signed in as").waitFor({ timeout: 10000 });
  await admin.getByRole("link", { name: "Admin" }).first().click();
  await admin.getByRole("table", { name: "Users" }).waitFor({ timeout: 10000 });
  check("admin dashboard lists accounts", (await admin.getByRole("table", { name: "Users" }).innerText()).includes("rowan"));
  await admin.screenshot({ path: `${shots}/24-admin-users.png`, fullPage: true });

  await admin.getByRole("link", { name: "Rowan Pike" }).click();
  await admin.getByTestId("fraud-signal").first().waitFor({ timeout: 10000 });
  const signals = (await admin.getByTestId("fraud-signal").allInnerTexts()).map((s) => s.split("\n")[0]);
  check("fraud signals flag the scripted account", signals.some((s) => /confidence never varies/i.test(s)) && signals.some((s) => /Input level is constant/i.test(s)), signals.join(" | "));
  await admin.getByRole("img", { name: "Heartbeat timeline" }).waitFor({ timeout: 10000 });
  check("admin can view the suspect's heartbeats", (await admin.getByRole("table", { name: "Heartbeat log" }).locator("tbody tr").count()) > 100);
  await admin.screenshot({ path: `${shots}/25-admin-suspect.png`, fullPage: true });

  await admin.getByRole("button", { name: "Ban…" }).click();
  await admin.getByLabel("Reason").fill("Scripted heartbeats: constant confidence and level");
  await admin.getByRole("button", { name: "Ban account" }).click();
  await admin.getByText(/Banned .* by @conductor/).waitFor({ timeout: 10000 });
  check("admin bans the account", true);

  await page.goto(`${base}#/leaderboard`);
  await page.getByTestId("leaderboard-row").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const names = await page.getByTestId("leaderboard-row").allInnerTexts();
  check("banned account disappears from the leaderboard", !names.some((n) => n.includes("Rowan")), `${names.length} row(s)`);

  const banned = await newPage();
  await banned.goto(`${base}#/account`);
  await banned.getByLabel("Username").fill("rowan");
  await banned.getByLabel("Password").fill("rowan-password");
  await banned.locator("form").getByRole("button", { name: "Sign in" }).last().click();
  await banned.getByRole("alert").filter({ hasText: "Scripted heartbeats" }).first().waitFor({ timeout: 10000 });
  check("banned user sees the reason when signing in", true);
  await banned.screenshot({ path: `${shots}/26-banned-login.png` });

  // The genuine musician's heartbeats, as an admin sees them.
  await admin.goto(`${base}#/admin`);
  await admin.getByRole("link", { name: "Maya Chen" }).click();
  await admin.getByRole("img", { name: "Heartbeat timeline" }).waitFor({ timeout: 10000 });
  const mayaSignals = await admin.getByTestId("fraud-signal").allInnerTexts();
  check("genuine practice raises no high/check signals", !mayaSignals.some((s) => /^(HIGH|CHECK)/i.test(s.trim())), mayaSignals.map((s) => s.split("\n")[0]).join(" | ") || "none");
  await admin.locator("#heartbeats").screenshot({ path: `${shots}/27-admin-heartbeats.png` });

  // Mobile
  const m = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await m.goto(`${base}#/leaderboard`);
  await m.getByTestId("leaderboard-row").first().waitFor({ timeout: 10000 });
  await m.screenshot({ path: `${shots}/28-mobile-leaderboard.png` });
  await m.goto(`${base}#/u/maya`);
  await m.getByText("Mic-verified").waitFor({ timeout: 10000 });
  await m.screenshot({ path: `${shots}/29-mobile-profile.png`, fullPage: true });

  check("no uncaught page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  check("accounts e2e run", false, e.message.split("\n")[0]);
} finally {
  await browser.close();
  kill();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
