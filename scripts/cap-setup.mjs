// Creates the native Capacitor projects (android/, ios/) and adds the
// microphone permission declarations JamTime needs. Idempotent.
//
//   npm run build && node scripts/cap-setup.mjs android|ios
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const platform = process.argv[2];
if (!["android", "ios"].includes(platform)) throw new Error("usage: node scripts/cap-setup.mjs android|ios");
const run = (cmd) => execSync(cmd, { stdio: "inherit" });

if (!existsSync(platform)) run(`npx cap add ${platform}`);

if (platform === "android") {
  const file = "android/app/src/main/AndroidManifest.xml";
  let xml = readFileSync(file, "utf8");
  for (const perm of ["android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS"]) {
    if (!xml.includes(perm)) xml = xml.replace("</manifest>", `    <uses-permission android:name="${perm}" />\n</manifest>`);
  }
  writeFileSync(file, xml);
  console.log("Android: RECORD_AUDIO + MODIFY_AUDIO_SETTINGS declared");
} else {
  const file = "ios/App/App/Info.plist";
  let plist = readFileSync(file, "utf8");
  if (!plist.includes("NSMicrophoneUsageDescription")) {
    plist = plist.replace(
      "<dict>",
      `<dict>\n\t<key>NSMicrophoneUsageDescription</key>\n\t<string>JamTime listens while you practise to detect which instrument you are playing. Audio is analysed on your device and never recorded or uploaded.</string>`,
    );
  }
  writeFileSync(file, plist);
  console.log("iOS: NSMicrophoneUsageDescription added");
}
run(`npx cap sync ${platform}`);
