// Runs the API server (tsx watch, :8787) and the Vite dev server (:5173,
// which proxies /api to :8787) together, with prefixed output. Ctrl+C stops
// both; if either exits, the other is stopped too.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const npm = isWin ? "npm.cmd" : "npm";

const procs = [
  { name: "server", color: 35, script: "server:dev" },
  { name: "web", color: 36, script: "dev" },
];

let stopping = false;
let exitCode = 0;

function pipe(stream, prefix, out) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) out.write(`${prefix} ${line}\n`);
  });
  stream.on("end", () => {
    if (buf) out.write(`${prefix} ${buf}\n`);
  });
}

function kill(p, signal = "SIGTERM") {
  if (p.exitCode !== null || p.signalCode !== null) return;
  try {
    // Each child leads its own process group (detached), so this also stops
    // what npm started (tsx, vite) rather than only npm itself.
    if (isWin) spawn("taskkill", ["/pid", String(p.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-p.pid, signal);
  } catch {
    /* already gone */
  }
}

function stopAll(code) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const { child } of procs) kill(child);
  // Force-kill anything still running after 5 s.
  setTimeout(() => {
    for (const { child } of procs) kill(child, "SIGKILL");
  }, 5000).unref();
}

for (const p of procs) {
  const prefix = process.stdout.isTTY ? `\x1b[${p.color}m[${p.name}]\x1b[0m` : `[${p.name}]`;
  const child = spawn(npm, ["run", "--silent", p.script], {
    cwd: root,
    // Output goes through a pipe, so tell the children to keep colours when we're on a terminal.
    env: process.stdout.isTTY && !("FORCE_COLOR" in process.env) ? { ...process.env, FORCE_COLOR: "1" } : process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWin,
    shell: isWin,
  });
  p.child = child;
  pipe(child.stdout, prefix, process.stdout);
  pipe(child.stderr, prefix, process.stderr);
  child.on("error", (e) => {
    process.stderr.write(`${prefix} failed to start: ${e.message}\n`);
    stopAll(1);
  });
  child.on("exit", (code, signal) => {
    if (!stopping) {
      process.stderr.write(`${prefix} exited (${signal ?? code}); stopping the others\n`);
      stopAll(code || 1);
    }
    if (procs.every((q) => q.child && (q.child.exitCode !== null || q.child.signalCode !== null))) process.exit(exitCode);
  });
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => stopAll(0));
