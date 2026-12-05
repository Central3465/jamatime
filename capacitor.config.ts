import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.jamtime.mobile",
  appName: "JamTime",
  webDir: "dist",
  android: {
    // Audio analysis needs the WebView to keep running while the screen is on.
    allowMixedContent: false,
  },
  plugins: {
    CapacitorSQLite: {
      iosDatabaseLocation: "Library/CapacitorDatabase",
      androidIsEncryption: false,
    },
  },
};

export default config;
