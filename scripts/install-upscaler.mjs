// `pnpm tools:upscaler`: downloads the Real-ESRGAN ncnn-vulkan binary + models into tools/realesrgan/.
// Deterministic, no AI needed. Re-run with --force to reinstall. Works on Windows, Linux and macOS.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, dim, isWin, ROOT, sh } from "./lib.mjs";

const RELEASE = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0";
const ZIPS = { win32: "realesrgan-ncnn-vulkan-20220424-windows.zip", linux: "realesrgan-ncnn-vulkan-20220424-ubuntu.zip", darwin: "realesrgan-ncnn-vulkan-20220424-macos.zip" };
const dest = path.join(ROOT, "tools", "realesrgan");
const exe = path.join(dest, isWin ? "realesrgan-ncnn-vulkan.exe" : "realesrgan-ncnn-vulkan");

const zipName = ZIPS[process.platform];
if (!zipName) {
  console.log(`no prebuilt Real-ESRGAN for ${process.platform}; the "fast" upscaler still works.`);
  process.exit(1);
}
if (fs.existsSync(exe) && !process.argv.includes("--force")) {
  check("Real-ESRGAN already installed", true, exe);
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vpd-esrgan-"));
const zip = path.join(tmp, zipName);
console.log(dim(`downloading ${RELEASE}/${zipName}`));
const res = await fetch(`${RELEASE}/${zipName}`);
if (!check("download", res.ok, `HTTP ${res.status}`)) process.exit(1);
fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));

// tar (bsdtar) ships with Windows 10+ and reads zip; unzip is the fallback elsewhere
fs.mkdirSync(dest, { recursive: true });
let out = sh("tar", ["-xf", zip, "-C", dest], { shell: false });
if (!out.ok) out = sh("unzip", ["-o", zip, "-d", dest], { shell: false });
if (!check("extract", out.ok, out.ok ? "" : out.out)) process.exit(1);

// some zips nest everything in a folder: flatten it
const inner = fs.readdirSync(dest).filter((n) => fs.statSync(path.join(dest, n)).isDirectory() && n !== "models");
if (!fs.existsSync(exe) && inner.length === 1) {
  const sub = path.join(dest, inner[0]);
  for (const n of fs.readdirSync(sub)) fs.renameSync(path.join(sub, n), path.join(dest, n));
  fs.rmSync(sub, { recursive: true, force: true });
}
if (!isWin && fs.existsSync(exe)) fs.chmodSync(exe, 0o755);
fs.rmSync(tmp, { recursive: true, force: true });

const models = fs.existsSync(path.join(dest, "models")) ? fs.readdirSync(path.join(dest, "models")).filter((m) => m.endsWith(".param")) : [];
check("binary", fs.existsSync(exe), exe);
check("models", models.length > 0, models.map((m) => m.replace(".param", "")).join(", "));

// one real frame through the GPU proves Vulkan works
const probeIn = path.join(dest, "_probe.png");
const probeOut = path.join(dest, "_probe_x2.png");
sh("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=64x64", "-frames:v", "1", probeIn], { shell: false });
const run = sh(exe, ["-i", probeIn, "-o", probeOut, "-n", "realesr-animevideov3", "-s", "2"], { shell: false, cwd: dest });
check("GPU test frame (Vulkan)", run.ok && fs.existsSync(probeOut), run.ok ? "" : run.out.split("\n").slice(-3).join(" | "));
fs.rmSync(probeIn, { force: true });
fs.rmSync(probeOut, { force: true });
