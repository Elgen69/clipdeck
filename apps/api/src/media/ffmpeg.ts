import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { run } from "./proc.js";

export interface ProbeInfo {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  majorBrand: string | null;
  hasAudio: boolean;
  hasVideo: boolean;
  fragmented: boolean;
  sizeBytes: number;
}

const MP4_LIKE = new Set([".mp4", ".m4v", ".mov", ".m4a"]);

export async function ffprobe(file: string): Promise<ProbeInfo | null> {
  const res = await run(
    config.ffprobe,
    ["-v", "error", "-show_entries", "format=duration:format_tags=major_brand:stream=codec_type,codec_name,width,height,nb_frames", "-of", "json", file],
    { timeoutMs: 30_000 },
  );
  if (res.code !== 0) return null;
  try {
    const info = JSON.parse(res.stdout || "{}") as {
      format?: { duration?: string; tags?: { major_brand?: string } };
      streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; nb_frames?: string }[];
    };
    const streams = info.streams ?? [];
    const v = streams.find((s) => s.codec_type === "video" && s.codec_name !== "mjpeg" && s.codec_name !== "png");
    const a = streams.find((s) => s.codec_type === "audio");
    const brand = info.format?.tags?.major_brand ?? null;
    const isMp4 = MP4_LIKE.has(path.extname(file).toLowerCase());
    const fragmented =
      isMp4 &&
      ((brand !== null && ["iso5", "iso6", "dash"].includes(brand)) ||
        streams.some((s) => (s.codec_type === "video" || s.codec_type === "audio") && (!s.nb_frames || s.nb_frames === "N/A" || s.nb_frames === "0")));
    const duration = Number(info.format?.duration);
    return {
      durationSec: Number.isFinite(duration) ? duration : null,
      width: v?.width ?? null,
      height: v?.height ?? null,
      videoCodec: v?.codec_name ?? null,
      audioCodec: a?.codec_name ?? null,
      majorBrand: brand,
      hasAudio: Boolean(a),
      hasVideo: Boolean(v),
      fragmented,
      sizeBytes: fs.statSync(file).size,
    };
  } catch {
    return null;
  }
}

async function rewriteInPlace(file: string, args: string[]): Promise<boolean> {
  const ext = path.extname(file);
  const tmp = path.join(path.dirname(file), `${path.basename(file, ext)}.vpdtmp${ext}`);
  const res = await run(config.ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-i", file, ...args, tmp]);
  if (res.code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
    fs.renameSync(tmp, file);
    return true;
  }
  fs.rmSync(tmp, { force: true });
  return false;
}

export function remuxFaststart(file: string, opts: { stripMetadata?: boolean } = {}) {
  const mp4 = MP4_LIKE.has(path.extname(file).toLowerCase());
  const metaArgs = opts.stripMetadata ? ["-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact"] : [];
  return rewriteInPlace(file, ["-map", "0", ...metaArgs, "-c", "copy", ...(mp4 ? ["-movflags", "+faststart"] : [])]);
}

export function stripMetadata(file: string) {
  return remuxFaststart(file, { stripMetadata: true });
}

export function stripAudio(file: string, opts: { stripMetadata?: boolean } = {}) {
  const mp4 = MP4_LIKE.has(path.extname(file).toLowerCase());
  const metaArgs = opts.stripMetadata ? ["-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact"] : [];
  return rewriteInPlace(file, ["-map", "0", "-map", "-0:a", ...metaArgs, "-c", "copy", ...(mp4 ? ["-movflags", "+faststart"] : [])]);
}

export async function convertToGif(file: string): Promise<string | null> {
  const ext = path.extname(file);
  const out = path.join(path.dirname(file), `${path.basename(file, ext)}.gif`);
  const vf = "fps=15,scale='min(720,iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3";
  const res = await run(
    config.ffmpeg,
    ["-y", "-hide_banner", "-loglevel", "error", "-i", file, "-vf", vf, "-loop", "0", out],
    { timeoutMs: 120_000 },
  );
  if (res.code === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) {
    fs.rmSync(file, { force: true });
    return out;
  }
  fs.rmSync(out, { force: true });
  return null;
}

export async function remuxTo(input: string, output: string, opts: { stripMetadata?: boolean } = {}): Promise<boolean> {
  const mp4 = MP4_LIKE.has(path.extname(output).toLowerCase());
  const metaArgs = opts.stripMetadata ? ["-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact"] : [];
  const res = await run(config.ffmpeg, [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    input,
    "-map",
    "0",
    ...metaArgs,
    "-c",
    "copy",
    ...(mp4 ? ["-movflags", "+faststart"] : []),
    output,
  ]);
  return res.code === 0 && fs.existsSync(output) && fs.statSync(output).size > 0;
}

export async function extractThumbnail(input: string, outJpg: string, durationSec: number | null): Promise<boolean> {
  const seekSec = durationSec && durationSec > 6 ? Math.min(30, Math.round(durationSec * 0.12)) : durationSec && durationSec > 1 ? 1 : 0;
  const runExtract = async (ss: number) => {
    const res = await run(
      config.ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...(ss > 0 ? ["-ss", String(ss)] : []),
        "-i",
        input,
        "-frames:v",
        "1",
        "-vf",
        "scale='min(320,iw)':-2:flags=lanczos",
        "-q:v",
        "4",
        outJpg,
      ],
      { timeoutMs: 20_000 },
    );
    return res.code === 0 && fs.existsSync(outJpg) && fs.statSync(outJpg).size > 0;
  };
  if (await runExtract(seekSec)) return true;
  if (seekSec > 0) return runExtract(0);
  return false;
}

export async function extractVoiceClip(
  input: string,
  outputMp3: string,
  opts: { startSec: number; durationSec: number; cleanLocal: boolean },
): Promise<boolean> {
  const start = Math.max(0, opts.startSec);
  const dur = Math.min(30, Math.max(5, opts.durationSec));
  const af = opts.cleanLocal ? ["-af", "highpass=f=85,lowpass=f=8000,afftdn=nf=-25,loudnorm"] : [];
  const res = await run(
    config.ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...(start > 0 ? ["-ss", String(start)] : []),
      "-t",
      String(dur),
      "-i",
      input,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "44100",
      ...af,
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      outputMp3,
    ],
    { timeoutMs: 45_000 },
  );
  return res.code === 0 && fs.existsSync(outputMp3) && fs.statSync(outputMp3).size > 0;
}
