// `pnpm icons`: renders apps/web/public/favicon.svg into the PNG icons (apple-touch, PWA, social preview)
// with a headless Chromium browser (Edge or Chrome). Deterministic; re-run after editing the SVG.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, isWin, ROOT, sh } from "./lib.mjs";

const PUB = path.join(ROOT, "apps/web/public");
const svg = fs.readFileSync(path.join(PUB, "favicon.svg"), "utf8");
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : PUB;

const candidates = isWin
  ? [
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
    ]
  : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
const browser = process.env.CHROME_BIN || candidates.find((c) => fs.existsSync(c));
if (!check("headless browser", Boolean(browser), browser ?? "set CHROME_BIN")) process.exit(1);

// name → [size, full bleed]. iOS and Android maskable icons get a square canvas: the OS applies its own rounded mask.
const ICONS = {
  "apple-touch-icon.png": [180, true],
  "icon-192.png": [192, false],
  "icon-512.png": [512, false],
  "icon-maskable-512.png": [512, true],
  "favicon-32.png": [32, false],
};
const square = (s) => s.replace(/<path id="squircle" d="[^"]*"\/>/, '<rect id="squircle" width="1024" height="1024"/>');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vpd-icons-"));
for (const [name, [size, fullBleed]] of Object.entries(ICONS)) {
  const art = (fullBleed ? square(svg) : svg).replace("<svg ", `<svg width="${size}" height="${size}" `);
  const html = `<!doctype html><html><body style="margin:0;background:transparent;width:${size}px;height:${size}px;overflow:hidden">${art}</body></html>`;
  const page = path.join(tmp, `${name}.html`);
  fs.writeFileSync(page, html);
  const out = path.join(outDir, name);
  const res = sh(
    browser,
    ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--default-background-color=00000000", `--window-size=${size},${size}`, `--screenshot=${out}`, `file:///${page.replace(/\\/g, "/")}`],
    { shell: false },
  );
  check(name, res.ok && fs.existsSync(out), res.ok ? `${size}px` : res.out.slice(-300));
}
fs.rmSync(tmp, { recursive: true, force: true });
