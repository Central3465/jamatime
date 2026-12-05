// Renders public/favicon.svg to the PNG icon sizes used by the PWA manifest and Tauri.
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
(async () => {
  const svg = fs.readFileSync(path.join(__dirname, "../public/favicon.svg"), "utf8");
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const size of [32, 128, 192, 256, 512]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`);
    const out = size === 192 || size === 512 ? `../public/icons/icon-${size}.png` : `../src-tauri/icons/${size}x${size}.png`;
    fs.mkdirSync(path.dirname(path.join(__dirname, out)), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, out), omitBackground: true });
  }
  await browser.close();
})();
