/**
 * Video → upscaled MP4, entirely in the browser:
 *   <video> seek per frame → Upscaler (WebGPU) → resize to target → WebCodecs H.264 (hardware) → mp4-muxer.
 * Audio is decoded once and re-encoded at 192 kbps AAC (or Opus) so the result has sound.
 */
import { ArrayBufferTarget, FileSystemWritableFileStreamTarget, Muxer } from "mp4-muxer";
import type { Upscaler } from "./engine";

export interface Progress {
  frame: number;
  frames: number;
  fps: number;
  etaSec: number | null;
}

export interface SourceInfo {
  width: number;
  height: number;
  durationSec: number;
  fps: number;
}

const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];

function once(target: EventTarget, event: string, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      target.removeEventListener(event, done);
      resolve();
    };
    target.addEventListener(event, done);
    signal?.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true });
  });
}

/** Loads a video element for `url` and measures its frame rate by watching a few real frames. */
export async function openVideo(url: string): Promise<{ video: HTMLVideoElement; info: SourceInfo }> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.src = url;
  await once(video, "loadeddata");

  let fps = 30;
  const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number })
    .requestVideoFrameCallback?.bind(video);
  if (rvfc) {
    const times: number[] = [];
    await new Promise<void>((resolve) => {
      const tick = (_: number, meta: { mediaTime: number }) => {
        times.push(meta.mediaTime);
        if (times.length >= 14) resolve();
        else rvfc(tick);
      };
      rvfc(tick);
      video.play().catch(() => resolve());
      setTimeout(resolve, 2500);
    });
    video.pause();
    const deltas = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 0.001).sort((a, b) => a - b);
    if (deltas.length) {
      const measured = 1 / deltas[Math.floor(deltas.length / 2)];
      fps = COMMON_FPS.reduce((best, f) => (Math.abs(f - measured) < Math.abs(best - measured) ? f : best), 30);
    }
  }
  video.currentTime = 0;
  await once(video, "seeked");
  return { video, info: { width: video.videoWidth, height: video.videoHeight, durationSec: video.duration, fps } };
}

async function seek(video: HTMLVideoElement, t: number, signal?: AbortSignal) {
  if (Math.abs(video.currentTime - t) < 1e-4) return;
  const p = once(video, "seeked", signal);
  video.currentTime = t;
  await p;
}

async function pickVideoCodec(width: number, height: number, fps: number, bitrate: number) {
  // High profile; level by size (4.0 ≤ 1080p, 5.1 ≤ 4K, 5.2 beyond)
  const pixels = width * height;
  const levels = pixels <= 2_097_152 ? ["640028", "640033"] : pixels <= 8_912_896 ? ["640033", "640034"] : ["640034"];
  for (const accel of ["prefer-hardware", "no-preference"] as const) {
    for (const level of levels) {
      const config: VideoEncoderConfig = {
        codec: `avc1.${level}`,
        width,
        height,
        bitrate,
        framerate: fps,
        bitrateMode: "variable",
        latencyMode: "quality",
        hardwareAcceleration: accel,
        avc: { format: "avc" },
      };
      const { supported } = await VideoEncoder.isConfigSupported(config);
      if (supported) return config;
    }
  }
  return null;
}

async function decodeAudio(blob: Blob): Promise<AudioBuffer | null> {
  try {
    return await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(await blob.arrayBuffer());
  } catch {
    return null; // silent video, or a codec the browser can't decode
  }
}

async function pickAudioCodec(sampleRate: number, numberOfChannels: number) {
  for (const [codec, muxCodec] of [
    ["mp4a.40.2", "aac"],
    ["opus", "opus"],
  ] as const) {
    const config: AudioEncoderConfig = { codec, sampleRate, numberOfChannels, bitrate: 192_000 };
    if ((await AudioEncoder.isConfigSupported(config)).supported) return { config, muxCodec };
  }
  return null;
}

export interface RenderOptions {
  upscaler: Upscaler;
  blob: Blob;
  video: HTMLVideoElement;
  info: SourceInfo;
  outWidth: number;
  outHeight: number;
  /** stream to disk (Chromium file picker) instead of building the file in memory */
  writable?: FileSystemWritableFileStream;
  signal: AbortSignal;
  onProgress(p: Progress): void;
}

/** Renders the whole video; resolves to the finished MP4 (null when it was streamed to `writable`). */
export async function renderVideo(o: RenderOptions): Promise<Blob | null> {
  const { info, outWidth: W, outHeight: H } = o;
  const frames = Math.max(1, Math.floor(info.durationSec * info.fps));
  const bitrate = Math.round(Math.min(60e6, W * H * info.fps * 0.16));
  const vConfig = await pickVideoCodec(W, H, info.fps, bitrate);
  if (!vConfig) throw new Error("this browser can't encode H.264 at that size. try a smaller target.");

  const audio = await decodeAudio(o.blob);
  const aCodec = audio ? await pickAudioCodec(audio.sampleRate, Math.min(2, audio.numberOfChannels)) : null;

  const target = o.writable ? new FileSystemWritableFileStreamTarget(o.writable) : new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: W, height: H, frameRate: info.fps },
    ...(aCodec && audio ? { audio: { codec: aCodec.muxCodec, sampleRate: audio.sampleRate, numberOfChannels: Math.min(2, audio.numberOfChannels) } } : {}),
    fastStart: o.writable ? { expectedVideoChunks: frames + 2, expectedAudioChunks: audio ? Math.ceil((audio.duration * audio.sampleRate) / 1024) + 64 : 0 } : "in-memory",
    firstTimestampBehavior: "offset",
  });

  let failure: unknown = null;
  const venc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => (failure = e) });
  venc.configure(vConfig);

  // ---- audio first (fast): the muxer interleaves by timestamp
  if (audio && aCodec) {
    const aenc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: (e) => (failure = e) });
    aenc.configure(aCodec.config);
    const ch = Math.min(2, audio.numberOfChannels);
    const block = 4096;
    for (let start = 0; start < audio.length; start += block) {
      const n = Math.min(block, audio.length - start);
      const data = new Float32Array(n * ch);
      for (let c = 0; c < ch; c++) data.set(audio.getChannelData(c).subarray(start, start + n), c * n);
      const ad = new AudioData({ format: "f32-planar", sampleRate: audio.sampleRate, numberOfFrames: n, numberOfChannels: ch, timestamp: Math.round((start / audio.sampleRate) * 1e6), data });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
  }

  // ---- video
  const sr = document.createElement("canvas"); // model output (w*s × h*s)
  const outCanvas = new OffscreenCanvas(W, H);
  const octx = outCanvas.getContext("2d")!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = "high";
  const started = performance.now();
  const gop = Math.round(info.fps * 2);

  for (let i = 0; i < frames; i++) {
    if (o.signal.aborted) throw new DOMException("cancelled", "AbortError");
    if (failure) throw failure;
    await seek(o.video, (i + 0.5) / info.fps, o.signal);
    await o.upscaler.run(o.video, info.width, info.height, sr, o.signal);
    octx.drawImage(sr, 0, 0, W, H);
    const frame = new VideoFrame(outCanvas, { timestamp: Math.round((i * 1e6) / info.fps), duration: Math.round(1e6 / info.fps) });
    venc.encode(frame, { keyFrame: i % gop === 0 });
    frame.close();
    while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 5));

    const elapsed = (performance.now() - started) / 1000;
    const rate = (i + 1) / elapsed;
    o.onProgress({ frame: i + 1, frames, fps: rate, etaSec: rate > 0 ? (frames - i - 1) / rate : null });
  }

  await venc.flush();
  venc.close();
  if (failure) throw failure;
  muxer.finalize();
  if (o.writable) {
    await o.writable.close();
    return null;
  }
  return new Blob([(target as ArrayBufferTarget).buffer], { type: "video/mp4" });
}
