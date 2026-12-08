// `pnpm tools:check`: checks every tool the app needs, with fix hints. Exit code 1 if anything required is missing.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { check, dim, failed, green, ROOT, sh, yellow } from "./lib.mjs";

const first = (s) => s.split(/\r?\n/)[0];
const [major, minor] = process.versions.node.split(".").map(Number);
check("node >= 22.5 (built-in sqlite)", major > 22 || (major === 22 && minor >= 5), process.version);

const pnpm = sh("pnpm", ["-v"]);
check("pnpm", pnpm.ok, pnpm.ok ? pnpm.out : "install: npm i -g pnpm");

const ytdlp = sh("yt-dlp", ["--version"], { shell: false });
check("yt-dlp", ytdlp.ok, ytdlp.ok ? ytdlp.out : "install: python -m pip install -U yt-dlp curl_cffi");

const imp = sh("yt-dlp", ["--list-impersonate-targets"], { shell: false });
const hasCurlCffi = imp.ok && /curl_cffi/i.test(imp.out) && !/unavailable/i.test(imp.out.split(/\r?\n/).find((l) => /chrome/i.test(l)) ?? "");
check("curl_cffi impersonation (needed by dailymotion & others)", hasCurlCffi, hasCurlCffi ? "" : "install: python -m pip install -U curl_cffi");

const ffmpeg = sh("ffmpeg", ["-version"], { shell: false });
check("ffmpeg", ffmpeg.ok, ffmpeg.ok ? first(ffmpeg.out) : "install: winget install Gyan.FFmpeg");
const ffprobe = sh("ffprobe", ["-version"], { shell: false });
check("ffprobe", ffprobe.ok, ffprobe.ok ? first(ffprobe.out) : "comes with ffmpeg");

// optional: AI upscaler (the "fast" upscaler needs only ffmpeg)
const esrgan = path.join(ROOT, "tools", "realesrgan", process.platform === "win32" ? "realesrgan-ncnn-vulkan.exe" : "realesrgan-ncnn-vulkan");
const hasEsrgan = fs.existsSync(process.env.REALESRGAN_BIN || esrgan);
console.log(`${hasEsrgan ? green("✓") : yellow("!")} Real-ESRGAN (AI upscaler, optional)${dim(hasEsrgan ? "" : "  install: pnpm tools:upscaler")}`);

const portFree = (port) =>
  new Promise((resolve) => {
    const srv = net.createServer().once("error", () => resolve(false)).once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
for (const [port, name] of [
  [9000, "api"],
  [5173, "web"],
]) {
  const free = await portFree(port);
  console.log(`${free ? dim("·") : yellow("!")} port ${port} (${name}) ${free ? dim("free") : yellow("in use (fine if the app is already running)")}`);
}

const n = failed();
console.log(n ? `\n${n} problem(s) found.` : "\nall good.");
process.exit(n ? 1 : 0);
