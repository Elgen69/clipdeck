import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  ENHANCE_ENGINES,
  ENHANCE_TARGETS,
  planUpscale,
  type EnhanceCapabilities,
  type EnhanceEngine,
  type EnhanceErrorCode,
  type EnhanceRequest,
  type Job,
  type MediaItem,
  type UpscalePlan,
} from "@vpd/shared";
import { config, tmpDir } from "../config.js";
import { queue, type TaskContext } from "../queue/jobs.js";
import { stores } from "../storage/adapters.js";
import { registerFile } from "../storage/library.js";
import { ffprobe } from "./ffmpeg.js";
import { childEnv, run } from "./proc.js";

const ENCODERS: Record<string, string[]> = {
  h264_nvenc: ["-c:v", "h264_nvenc", "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-cq", "17", "-b:v", "0", "-spatial-aq", "1", "-profile:v", "high"],
  h264_amf: ["-c:v", "h264_amf", "-quality", "quality", "-rc", "cqp", "-qp_i", "16", "-qp_p", "18"],
  h264_qsv: ["-c:v", "h264_qsv", "-preset", "veryslow", "-global_quality", "18"],
  h264_videotoolbox: ["-c:v", "h264_videotoolbox", "-q:v", "72"],
  libx264: ["-c:v", "libx264", "-preset", "slow", "-crf", "16"],
};

const MODELS_DIR = () => path.join(path.dirname(config.realesrgan), "models");
const hasModel = (name: string) => fs.existsSync(path.join(MODELS_DIR(), `${name}.param`));

const ffOk = async (args: string[]) =>
  (await run(config.ffmpeg, ["-hide_banner", "-loglevel", "error", ...args], { timeoutMs: 30_000 })).code === 0;

async function detect(): Promise<EnhanceCapabilities> {
  let encoder = "libx264";
  const forced = process.env.ENHANCE_ENCODER;
  for (const name of forced && ENCODERS[forced] ? [forced] : Object.keys(ENCODERS)) {
    if (name === "libx264") break;
    if (await ffOk(["-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-frames:v", "1", ...ENCODERS[name], "-f", "null", "-"])) {
      encoder = name;
      break;
    }
  }
  const gpuScaling = await ffOk(["-f", "lavfi", "-i", "testsrc2=s=64x64", "-frames:v", "1", "-vf", "libplacebo=w=128:h=128", "-f", "null", "-"]);
  const esrgan = fs.existsSync(config.realesrgan);
  const missing = "not installed: run `pnpm tools:upscaler`";
  const hwEncode = encoder !== "libx264";
  return {
    enabled: config.enhanceEnabled,
    encoder,
    gpuScaling,
    engines: [
      {
        id: "fast",
        label: "fast",
        available: true,
        note: `${gpuScaling ? "GPU" : "CPU"} lanczos scaling + debanding + light sharpening. Quick and clean, but it can't invent detail.`,
        fpsAt360p: hwEncode ? 120 : 35,
      },
      {
        id: "ai",
        label: "AI",
        available: esrgan && hasModel("realesr-animevideov3-x2"),
        note: esrgan ? "Real-ESRGAN video model: restores edges and removes compression blocks. Works on any footage; strongest on animation." : missing,
        fpsAt360p: 13,
      },
      {
        id: "ai-best",
        label: "AI best",
        available: esrgan && hasModel("realesrgan-x4plus"),
        note: esrgan ? "Real-ESRGAN x4plus: the most detail for live action, but very slow. Best for short clips." : missing,
        fpsAt360p: 0.6,
      },
    ],
  };
}

let cached: Promise<EnhanceCapabilities> | null = null;
export function capabilities(refresh = false) {
  if (!cached || refresh) cached = detect();
  return cached;
}

interface VideoInfo {
  fps: string;
  fpsNum: number;
  frames: number;
  durationSec: number;
  audioCodec: string | null;
}

async function videoInfo(file: string): Promise<VideoInfo> {
  const res = await run(config.ffprobe, [
    "-v", "error",
    "-show_entries", "stream=codec_type,codec_name,avg_frame_rate,r_frame_rate,nb_frames:format=duration",
    "-of", "json", file,
  ]);
  const info = JSON.parse(res.stdout || "{}") as {
    streams?: { codec_type?: string; codec_name?: string; avg_frame_rate?: string; r_frame_rate?: string; nb_frames?: string }[];
    format?: { duration?: string };
  };
  const v = info.streams?.find((s) => s.codec_type === "video");
  const a = info.streams?.find((s) => s.codec_type === "audio");
  const rate = (r?: string) => {
    const [n, d] = (r ?? "").split("/").map(Number);
    return n > 0 && d > 0 ? n / d : 0;
  };
  let fps = v?.avg_frame_rate && rate(v.avg_frame_rate) ? v.avg_frame_rate : v?.r_frame_rate && rate(v.r_frame_rate) ? v.r_frame_rate : "30";
  let fpsNum = rate(fps.includes("/") ? fps : `${fps}/1`);
  if (fpsNum > 120) {
    fps = "60";
    fpsNum = 60;
  }
  const durationSec = Number(info.format?.duration) || 0;
  const frames = Number(v?.nb_frames) || Math.max(1, Math.round(durationSec * fpsNum));
  return { fps, fpsNum, frames, durationSec, audioCodec: a?.codec_name ?? null };
}

const MP4_AUDIO = new Set(["aac", "mp3", "opus", "ac3", "eac3", "flac", "alac"]);
const audioArgs = (codec: string | null) => (!codec ? [] : MP4_AUDIO.has(codec) ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "256k"]);

function spawnTracked(ctx: TaskContext, cmd: string, args: string[]) {
  const child = spawn(cmd, args, { env: childEnv, windowsHide: true });
  ctx.track(child);
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr = (stderr + d).slice(-4000)));
  const done = new Promise<number>((resolve) => {
    child.on("error", (err) => {
      stderr += String(err);
      resolve(-1);
    });
    child.on("close", (code) => resolve(code ?? -1));
  });
  return { child, done, log: () => stderr };
}

function fail(what: string, log: string): never {
  console.error(`[enhance] ${what} failed:\n${log.trim()}`);
  throw "error.enhance.failed" satisfies EnhanceErrorCode;
}

async function* pngFrames(stream: Readable): AsyncGenerator<Buffer> {
  let buf: Buffer = Buffer.alloc(0);
  const end = (b: Buffer) => {
    let off = 8;
    while (off + 8 <= b.length) {
      const next = off + 12 + b.readUInt32BE(off);
      if (next > b.length) return -1;
      if (b.toString("latin1", off + 4, off + 8) === "IEND") return next;
      off = next;
    }
    return -1;
  };
  for await (const chunk of stream) {
    buf = buf.length ? Buffer.concat([buf, chunk as Buffer]) : (chunk as Buffer);
    let e: number;
    while (buf.length > 8 && (e = end(buf)) > 0) {
      yield Buffer.from(buf.subarray(0, e));
      buf = buf.subarray(e);
    }
  }
}

function progress(ctx: TaskContext, done: number, total: number, startedAt: number, label: string) {
  const elapsed = (Date.now() - startedAt) / 1000;
  const rate = elapsed > 0 ? done / elapsed : 0;
  ctx.update(
    {
      status: "processing",
      stage: `${label} · ${done}/${total} frames${rate ? ` · ${rate.toFixed(1)} fps` : ""}`,
      percent: Math.min(99, (done / total) * 100),
      eta: rate ? Math.round((total - done) / rate) : null,
    },
    true,
  );
}

async function runFast(ctx: TaskContext, src: string, out: string, plan: UpscalePlan, info: VideoInfo, denoise: boolean, caps: EnhanceCapabilities) {
  const chain = [
    ...(denoise ? ["hqdn3d=1.5:1.5:3:3"] : []),
    caps.gpuScaling
      ? `libplacebo=w=${plan.width}:h=${plan.height}:upscaler=ewa_lanczossharp:deband=true:format=yuv420p`
      : `scale=${plan.width}:${plan.height}:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p`,
    "cas=strength=0.3",
  ];
  const p = spawnTracked(ctx, config.ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1",
    "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", chain.join(","),
    ...ENCODERS[caps.encoder], ...audioArgs(info.audioCodec),
    "-movflags", "+faststart", out,
  ]);
  const startedAt = Date.now();
  let buf = "";
  p.child.stdout?.setEncoding("utf8").on("data", (d: string) => {
    buf += d;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const m = /^frame=(\d+)/.exec(line);
      if (m) progress(ctx, Number(m[1]), info.frames, startedAt, "upscaling");
    }
  });
  if ((await p.done) !== 0 && !ctx.cancelled()) fail("ffmpeg (fast)", p.log());
}

const BATCH = 90;

async function runAI(ctx: TaskContext, src: string, out: string, plan: UpscalePlan, info: VideoInfo, engine: EnhanceEngine, caps: EnhanceCapabilities, work: string) {
  const model = engine === "ai-best" ? "realesrgan-x4plus" : "realesr-animevideov3";
  const scale = engine === "ai-best" ? 4 : Math.min(4, Math.max(2, Math.ceil(plan.factor - 0.01)));
  const inDir = path.join(work, "in");
  const outDir = path.join(work, "out");
  const videoOnly = path.join(work, "video.mp4");
  fs.mkdirSync(inDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const extract = spawnTracked(ctx, config.ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-i", src, "-map", "0:v:0",
    "-fps_mode", "cfr", "-r", info.fps, "-pix_fmt", "rgb24",
    "-c:v", "png", "-compression_level", "1", "-f", "image2pipe", "-",
  ]);
  const encode = spawnTracked(ctx, config.ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "image2pipe", "-framerate", info.fps, "-c:v", "png", "-i", "-",
    "-vf", `scale=${plan.width}:${plan.height}:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p`,
    ...ENCODERS[caps.encoder], "-an", videoOnly,
  ]);
  encode.child.stdin!.on("error", () => {});

  const startedAt = Date.now();
  let index = 0;
  const flush = async (batch: Buffer[]) => {
    batch.forEach((png, i) => fs.writeFileSync(path.join(inDir, `${String(index + i).padStart(8, "0")}.png`), png));
    const sr = spawnTracked(ctx, config.realesrgan, ["-i", inDir, "-o", outDir, "-n", model, "-s", String(scale), "-m", MODELS_DIR(), "-f", "png"]);
    if ((await sr.done) !== 0) {
      if (ctx.cancelled()) return;
      fail("realesrgan-ncnn-vulkan", sr.log());
    }
    for (const name of fs.readdirSync(outDir).sort()) {
      const file = path.join(outDir, name);
      if (!encode.child.stdin!.write(fs.readFileSync(file))) await once(encode.child.stdin!, "drain");
      fs.rmSync(file, { force: true });
    }
    for (const name of fs.readdirSync(inDir)) fs.rmSync(path.join(inDir, name), { force: true });
    index += batch.length;
    progress(ctx, index, Math.max(index, info.frames), startedAt, `AI upscaling (${model})`);
  };

  let batch: Buffer[] = [];
  for await (const png of pngFrames(extract.child.stdout!)) {
    if (ctx.cancelled()) return;
    batch.push(png);
    if (batch.length >= BATCH) {
      await flush(batch);
      batch = [];
    }
  }
  if (batch.length) await flush(batch);
  if (ctx.cancelled()) return;
  if ((await extract.done) !== 0) fail("ffmpeg (decode)", extract.log());
  encode.child.stdin!.end();
  if ((await encode.done) !== 0) fail("ffmpeg (encode)", encode.log());

  ctx.update({ stage: "adding audio back", percent: 99, eta: null });
  const mux = spawnTracked(ctx, config.ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error", "-i", videoOnly, "-i", src,
    "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "copy", ...audioArgs(info.audioCodec),
    "-movflags", "+faststart", out,
  ]);
  if ((await mux.done) !== 0 && !ctx.cancelled()) fail("ffmpeg (mux)", mux.log());
}

function uniqueOutput(base: string) {
  for (let n = 1; ; n++) {
    const name = `${base}${n > 1 ? ` (${n})` : ""}.mp4`;
    if (!fs.existsSync(path.join(config.mediaDir, name))) return name;
  }
}

function moveInto(from: string, to: string) {
  try {
    fs.renameSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
    fs.rmSync(from, { force: true });
  }
}

export type EnhanceStart = { ok: true; job: Job } | { ok: false; code: EnhanceErrorCode; status: number };

const MAX_ENHANCE_QUEUE = Math.max(1, Number(process.env.ENHANCE_MAX_QUEUE ?? 3));
const MAX_ENHANCE_PER_MIN = Math.max(0, Number(process.env.ENHANCE_RATE_LIMIT ?? 5));
const activeEnhanceKeys = new Set<string>();
const enhanceHitsByIp = new Map<string, number[]>();

function checkRateLimit(clientKey: string): boolean {
  if (MAX_ENHANCE_PER_MIN <= 0) return true;
  const now = Date.now();
  const recent = (enhanceHitsByIp.get(clientKey) ?? []).filter((ts) => now - ts < 60_000);
  if (recent.length >= MAX_ENHANCE_PER_MIN) {
    enhanceHitsByIp.set(clientKey, recent);
    return false;
  }
  recent.push(now);
  enhanceHitsByIp.set(clientKey, recent);
  return true;
}

export async function startEnhance(media: MediaItem, body: unknown, clientKey = "local"): Promise<EnhanceStart> {
  const bad = (code: EnhanceErrorCode, status = 400): EnhanceStart => ({ ok: false, code, status });
  if (!config.enhanceEnabled) return bad("error.enhance.disabled", 403);

  const req = (body && typeof body === "object" ? body : {}) as EnhanceRequest;
  const engine = req.engine ?? "fast";
  const target = req.target ?? "auto";
  if (!ENHANCE_ENGINES.includes(engine) || !ENHANCE_TARGETS.includes(target)) return bad("error.enhance.invalid");
  if (!media.width || !media.height) return bad("error.enhance.not_video");

  const src = stores.storage.localPath(media.storageKey);
  if (!src || !fs.existsSync(src)) return bad("error.enhance.not_video", 404);

  const plan = planUpscale(media.width, media.height, target, req.force === true);
  if (!plan) return bad("error.enhance.not_needed", 409);

  const caps = await capabilities();
  if (!caps.engines.find((e) => e.id === engine)?.available) return bad("error.enhance.engine_unavailable", 409);

  const dedupeKey = `${media.id}:${engine}:${plan.shortSide}`;
  if (activeEnhanceKeys.has(dedupeKey)) return bad("error.enhance.already_running", 409);

  const activeEnhanceCount = queue.list().filter((j) => j.kind === "enhance" && (j.status === "queued" || j.status === "processing")).length;
  if (activeEnhanceCount >= MAX_ENHANCE_QUEUE) return bad("error.enhance.busy", 429);

  if (!checkRateLimit(clientKey)) return bad("error.enhance.rate_limited", 429);

  const label = engine === "fast" ? "upscaled" : "AI upscaled";
  const filename = uniqueOutput(`${media.filename.replace(/\.[^.]+$/, "")} (${label} ${plan.shortSide}p)`);
  const title = `${media.title} (${label} ${plan.shortSide}p)`;

  activeEnhanceKeys.add(dedupeKey);
  const job = queue.startTask({ url: media.sourceUrl ?? "", service: media.platform, title, filename }, async (ctx) => {
    ctx.update({ status: "processing", stage: "reading source", percent: null });
    const work = path.join(tmpDir, `enhance-${ctx.job.id}`);
    const tmpOut = path.join(work, "result.mp4");
    fs.mkdirSync(work, { recursive: true });
    try {
      const info = await videoInfo(src);
      if (engine === "fast") await runFast(ctx, src, tmpOut, plan, info, req.denoise !== false, caps);
      else await runAI(ctx, src, tmpOut, plan, info, engine, caps, work);
      if (ctx.cancelled()) return;
      if (!fs.existsSync(tmpOut)) throw "error.enhance.failed" satisfies EnhanceErrorCode;

      const final = path.join(config.mediaDir, filename);
      moveInto(tmpOut, final);
      const probe = await ffprobe(final);
      const item = await registerFile(final, { sourceUrl: media.sourceUrl, platform: media.platform, title, probe });
      ctx.update({
        status: "done",
        stage: `done · ${item.width}x${item.height}`,
        percent: 100,
        eta: null,
        filename: item.filename,
        mediaId: item.id,
        totalBytes: item.sizeBytes,
        downloadedBytes: item.sizeBytes,
      });
    } finally {
      activeEnhanceKeys.delete(dedupeKey);
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
  queue.waitFor(job.id).finally(() => activeEnhanceKeys.delete(dedupeKey));
  return { ok: true, job };
}

