// End-to-end test of the built app in Chromium with a *fake microphone*:
// Chromium plays a WAV file as the capture device, so the whole real pipeline
// runs (getUserMedia → AudioWorklet → resampler → YAMNet → engine → tracker → SQLite/IndexedDB → UI).
//
//   npm run build && npm run e2e [-- --clip=eval/data/clips/switch-flute-piano-flute.wav]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const clip = resolve(process.argv.find((a) => a.startsWith("--clip="))?.slice(7) ?? "eval/data/clips/switch-flute-piano-flute.wav");
if (!existsSync(clip)) throw new Error(`Missing ${clip}: run eval/build-clips.mjs first`);
const shots = "e2e/screenshots";
mkdirSync(shots, { recursive: true });
const PORT = 4179;
const server = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { stdio: ["ignore", "pipe", "inherit"], detached: true });
const kill = () => { try { process.kill(-server.pid); } catch { /* gone */ } };
process.on("exit", kill);
await new Promise((res) => server.stdout.on("data", (d) => String(d).includes("Local") && res()));

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); };

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${clip}`, "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: "dark", permissions: ["microphone"] });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
// Known benign: headless Chromium in some sandboxes can't write the 23 MB WASM
// runtime to its HTTP cache; MediaPipe then falls back to ArrayBuffer instantiation.
const BENIGN = /XNNPACK|inference_feedback|ERR_CACHE_WRITE_FAILURE|wasm streaming compile failed|falling back to ArrayBuffer/;
page.on("console", (m) => m.type() === "error" && !BENIGN.test(m.text()) && errors.push(m.text()));
const base = `http://localhost:${PORT}/`;
const headline = () => page.getByTestId("live-headline").innerText();

try {
  await page.goto(base);
  await page.getByText("Recent sessions").waitFor({ timeout: 20000 });
  check("dashboard renders", true);
  check("microphone is off on launch", (await page.getByTestId("mic-pill").innerText()).includes("Mic off"));
  await page.screenshot({ path: `${shots}/01-dashboard-empty.png` });

  await page.goto(`${base}#/live`);
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.getByTestId("mic-pill").filter({ hasText: /Mic on|REC/ }).waitFor({ timeout: 20000 });
  check("mic indicator turns on after explicit start", true);

  const t0 = Date.now();
  await page.waitForFunction(() => /Playing Flute/.test(document.querySelector('[data-testid="live-headline"]')?.textContent ?? ""), null, { timeout: 30000 });
  check("detects flute from the microphone", true, `${((Date.now() - t0) / 1000).toFixed(1)} s after start`);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${shots}/02-live-flute.png` });
  const conf = await page.getByTestId("live-confidence").innerText();
  check("shows classification confidence", /\d+%/.test(conf), conf);

  await page.waitForFunction(() => /Playing Piano/.test(document.querySelector('[data-testid="live-headline"]')?.textContent ?? ""), null, { timeout: 45000 });
  check("recognises the switch to piano", true, `${((Date.now() - t0) / 1000).toFixed(1)} s after start (piano starts at ~33 s in the clip)`);
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${shots}/03-live-piano.png` });

  await page.waitForFunction(() => /Playing Flute/.test(document.querySelector('[data-testid="live-headline"]')?.textContent ?? ""), null, { timeout: 40000 });
  check("recognises the switch back to flute", true, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const timer = await page.getByTestId("live-timer").innerText();
  check("live session timer runs", timer !== "00:00", timer);

  await page.getByRole("button", { name: "Stop microphone" }).click();
  await page.getByTestId("mic-pill").filter({ hasText: "Mic off" }).waitFor({ timeout: 10000 });
  check("mic indicator turns off after stop", true);
  const tracks = await page.evaluate(() => navigator.mediaDevices.enumerateDevices().then(() => "ok"));
  check("browser reports devices after stop", tracks === "ok");

  await page.goto(`${base}#/history`);
  const row = page.locator("button", { hasText: /Flute · Piano|Piano · Flute/ }).first();
  await row.waitFor({ timeout: 10000 });
  check("session saved with flute and piano segments", true, await row.innerText().then((t) => t.replace(/\s+/g, " ")));
  await page.screenshot({ path: `${shots}/04-history.png` });
  await row.click();
  await page.getByText("Practised").waitFor();
  await page.screenshot({ path: `${shots}/05-session-detail.png` });
  await page.keyboard.press("Escape");

  // Data survives a reload (IndexedDB persistence).
  await page.waitForTimeout(1200);
  await page.reload();
  await page.goto(`${base}#/history`);
  await page.locator("button", { hasText: /Flute · Piano|Piano · Flute/ }).first().waitFor({ timeout: 10000 });
  check("history persists across reload", true);

  // Manual session + edit flow.
  await page.getByRole("button", { name: "Add session" }).first().click();
  await page.getByRole("dialog").locator("select").first().selectOption("drums");
  await page.getByRole("dialog").getByRole("button", { name: "Add session" }).click();
  await page.getByText("Session added").waitFor();
  check("manual session can be added", true);
  await page.locator("button", { hasText: "added manually" }).filter({ hasText: "Drums" }).first().waitFor({ timeout: 5000 });
  check("manual session appears in history with the chosen instrument", true);

  for (const [route, name] of [["analytics", "06-analytics"], ["instruments", "07-instruments"], ["settings", "08-settings"], ["", "09-dashboard"]]) {
    await page.goto(`${base}#/${route}`);
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${shots}/${name}.png`, fullPage: route !== "settings" });
  }
  const today = await page.locator(".card", { hasText: "Today" }).first().innerText();
  check("dashboard shows today's practice", !/^Today\s*0s/.test(today.trim()), today.replace(/\s+/g, " "));

  // Light theme + mobile layout.
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/10-dashboard-light.png` });
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "dark", isMobile: true, hasTouch: true });
  const mp = await mobile.newPage();
  await mp.goto(base);
  await mp.getByText("Recent sessions").waitFor({ timeout: 20000 });
  await mp.screenshot({ path: `${shots}/11-mobile-dashboard.png` });
  await mp.goto(`${base}#/live`);
  await mp.waitForTimeout(500);
  await mp.screenshot({ path: `${shots}/12-mobile-live.png` });

  check("no uncaught page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  check("e2e run", false, e.message.split("\n")[0]);
  await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
  console.log("headline:", await headline().catch(() => "?"));
} finally {
  await browser.close();
  kill();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
