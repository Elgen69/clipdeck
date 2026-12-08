// `pnpm e2e:upscale`: proves the in-browser AI upscaler end to end on this machine's GPU, without a human.
// 1. starts the Vite dev server, 2. opens headless Edge/Chrome with WebGPU via the DevTools protocol,
// 3. runs the real engine.ts on a frame and compares it with the official Real-ESRGAN ncnn build (PSNR),
// 4. renders a short video with audio through pipeline.ts and checks the MP4 with ffprobe.
// Needs: `pnpm models:web`, and `pnpm tools:upscaler` for step 3. No network.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, dim, failed, isWin, ROOT, sh } from "./lib.mjs";

const PORT = 5199;
const CDP = 9333;
const WEB = path.join(ROOT, "apps/web");
const fixtures = path.join(WEB, "public", "__e2e__");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "vpd-e2e-"));
const procs = [];

function finish(code) {
  for (const p of procs) {
    if (isWin && p.pid) sh("taskkill", ["/pid", String(p.pid), "/T", "/F"], { shell: false });
    else p.kill();
  }
  fs.rmSync(fixtures, { recursive: true, force: true });
  try {
    fs.rmSync(work, { recursive: true, force: true });
  } catch {}
  process.exit(code);
}

if (!check("web models built", fs.existsSync(path.join(WEB, "public/models/models.json")), "run: pnpm models:web")) finish(1);

// ---- fixtures (served by Vite from public/__e2e__, deleted afterwards)
fs.mkdirSync(fixtures, { recursive: true });
const ff = (args) => sh("ffmpeg", ["-v", "error", "-y", ...args], { shell: false });
ff(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(fixtures, "clip.mp4")]);
ff(["-f", "lavfi", "-i", "testsrc2=size=160x96", "-frames:v", "1", path.join(fixtures, "frame.png")]);

const browser = [
  process.env.CHROME_BIN,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((b) => b && fs.existsSync(b));
if (!check("headless browser", Boolean(browser), browser ?? "set CHROME_BIN")) finish(1);

// ---- servers
const vite = spawn(process.execPath, [path.join(WEB, "node_modules/vite/bin/vite.js"), "--port", String(PORT), "--strictPort"], { cwd: WEB, stdio: "pipe" });
procs.push(vite);
const chrome = spawn(
  browser,
  ["--headless=new", "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--no-first-run", "--no-default-browser-check", `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(work, "profile")}`, "about:blank"],
  { stdio: "ignore" },
);
procs.push(chrome);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
  }
  return null;
}

const pageWs = await until(async () => (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl);
const viteUp = await until(async () => (await fetch(`http://127.0.0.1:${PORT}/`)).ok);
if (!check("vite + browser up", Boolean(pageWs && viteUp))) finish(1);

// ---- minimal DevTools protocol client
const ws = new WebSocket(pageWs);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
async function evaluate(expression, timeout = 600_000) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result?.result?.value;
}

await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/#/upscale` });
await sleep(3000);

try {
  const gpu = await evaluate(`(async () => { const a = await navigator.gpu?.requestAdapter(); return a ? (a.info?.description || a.info?.vendor || "yes") : null })()`);
  if (!check("WebGPU adapter in the browser", Boolean(gpu), String(gpu))) finish(1);

  // ---- 1. one frame vs the official ncnn build
  const frame = await evaluate(`(async () => {
    const { Upscaler, listModels } = await import("/src/features/upscale/engine.ts");
    const model = (await listModels()).find((m) => m.id === "realesr-animevideov3");
    const u = await Upscaler.load(model);
    const img = new Image(); img.src = "/__e2e__/frame.png"; await img.decode();
    const out = document.createElement("canvas");
    const t0 = performance.now();
    await u.run(img, img.width, img.height, out);
    const ms = performance.now() - t0;
    const px = out.getContext("2d").getImageData(0, 0, out.width, out.height).data;
    let bin = ""; for (let i = 0; i < px.length; i++) bin += String.fromCharCode(px[i]);
    return { w: out.width, h: out.height, ms, rgba: btoa(bin) };
  })()`);
  check("engine: 160x96 → 640x384", frame?.w === 640 && frame?.h === 384, `${frame?.w}x${frame?.h} in ${frame?.ms?.toFixed(0)}ms`);

  const exe = path.join(ROOT, "tools/realesrgan", isWin ? "realesrgan-ncnn-vulkan.exe" : "realesrgan-ncnn-vulkan");
  if (fs.existsSync(exe) && frame) {
    const ncnnPng = path.join(work, "ncnn.png");
    sh(exe, ["-i", path.join(fixtures, "frame.png"), "-o", ncnnPng, "-n", "realesr-animevideov3", "-s", "4", "-m", path.join(path.dirname(exe), "models")], { shell: false });
    const raw = spawn("ffmpeg", ["-v", "error", "-i", ncnnPng, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
    const chunks = [];
    for await (const c of raw.stdout) chunks.push(c);
    const ref = Buffer.concat(chunks);
    const ours = Buffer.from(frame.rgba, "base64");
    let se = 0;
    let n = 0;
    for (let y = 64; y < 384 - 64; y++)
      for (let x = 64; x < 640 - 64; x++)
        for (let c = 0; c < 3; c++) {
          const i = (y * 640 + x) * 4 + c;
          se += (ours[i] - ref[i]) ** 2;
          n++;
        }
    const psnr = 10 * Math.log10((255 * 255) / Math.max(se / n, 1e-9));
    check("engine output matches official Real-ESRGAN (ncnn)", psnr > 40, `interior PSNR ${psnr.toFixed(1)} dB`);
  } else console.log(dim("  (ncnn comparison skipped: pnpm tools:upscaler)"));

  // ---- 2. full video with audio
  const video = await evaluate(`(async () => {
    const { Upscaler, listModels } = await import("/src/features/upscale/engine.ts");
    const { openVideo, renderVideo } = await import("/src/features/upscale/pipeline.ts");
    const { planUpscale } = await import("/@fs/${ROOT.replace(/\\/g, "/")}/packages/shared/src/enhance.ts");
    const blob = await (await fetch("/__e2e__/clip.mp4")).blob();
    const { video, info } = await openVideo(URL.createObjectURL(blob));
    const plan = planUpscale(info.width, info.height, "auto");
    const u = await Upscaler.load((await listModels()).find((m) => m.id === "realesr-general-x4v3"));
    const t0 = performance.now();
    const out = await renderVideo({ upscaler: u, blob, video, info, outWidth: plan.width, outHeight: plan.height, signal: new AbortController().signal, onProgress() {} });
    const buf = new Uint8Array(await out.arrayBuffer());
    let bin = ""; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
    return { info, ms: performance.now() - t0, mp4: btoa(bin) };
  })()`);
  const mp4 = path.join(work, "out.mp4");
  fs.writeFileSync(mp4, Buffer.from(video.mp4, "base64"));
  const probe = JSON.parse(sh("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration", "-of", "json", mp4], { shell: false }).out || "{}");
  const v = probe.streams?.find((s) => s.codec_type === "video");
  const a = probe.streams?.find((s) => s.codec_type === "audio");
  check("pipeline: detects 25 fps", video.info.fps === 25, String(video.info.fps));
  check("pipeline: 320x240 → 1440x1080 H.264", v?.codec_name === "h264" && v.width === 1440 && v.height === 1080, `${v?.codec_name} ${v?.width}x${v?.height}, ${(video.ms / 1000).toFixed(1)}s for ${Math.round(video.info.durationSec * video.info.fps)} frames`);
  check("pipeline: audio kept", Boolean(a), a?.codec_name);
  check("pipeline: duration ≈ 2s", Math.abs(Number(probe.format?.duration) - 2) < 0.2, probe.format?.duration);
} catch (err) {
  check("e2e run", false, String(err).slice(0, 400));
}

const n = failed();
console.log(n ? `\n${n} check(s) failed.` : "\ne2e upscale ok.");
finish(n ? 1 : 0);
