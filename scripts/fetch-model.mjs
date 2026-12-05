// Downloads Google's YAMNet audio classifier (MediaPipe TFLite build, Apache-2.0)
// into public/models so classification runs fully on-device.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite";
const dest = join(root, "public/models/yamnet.tflite");

if (existsSync(dest) && !process.argv.includes("--force")) {
  const sha = createHash("sha256").update(readFileSync(dest)).digest("hex");
  console.log(`[fetch-model] already present (sha256 ${sha.slice(0, 16)}…)`);
  process.exit(0);
}
mkdirSync(dirname(dest), { recursive: true });
const res = await fetch(MODEL_URL);
if (!res.ok) throw new Error(`Download failed: ${res.status} ${res.statusText}`);
const buf = Buffer.from(await res.arrayBuffer());
writeFileSync(dest, buf);
const sha = createHash("sha256").update(buf).digest("hex");
console.log(`[fetch-model] saved ${buf.length} bytes to public/models/yamnet.tflite (sha256 ${sha})`);
