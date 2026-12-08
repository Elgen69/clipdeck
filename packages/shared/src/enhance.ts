/** extension: server-side upscaler (`/api/enhance/*`, `POST /api/media/:id/enhance`). */

export const ENHANCE_ENGINES = ["fast", "ai", "ai-best"] as const;
export type EnhanceEngine = (typeof ENHANCE_ENGINES)[number];

/** target short side in pixels ("1080" = 1080p for landscape, 1080 wide for portrait) */
export const ENHANCE_TARGETS = ["auto", "720", "1080", "1440", "2160"] as const;
export type EnhanceTarget = (typeof ENHANCE_TARGETS)[number];

export interface EnhanceRequest {
  engine?: EnhanceEngine;
  target?: EnhanceTarget;
  denoise?: boolean;
  force?: boolean;
}

export interface EnhanceEngineInfo {
  id: EnhanceEngine;
  label: string;
  available: boolean;
  note: string;
  fpsAt360p: number;
}

export interface EnhanceCapabilities {
  enabled: boolean;
  engines: EnhanceEngineInfo[];
  encoder: string;
  gpuScaling: boolean;
}

export const ENHANCE_ERRORS = {
  "error.enhance.disabled": "upscaling is turned off on this instance.",
  "error.enhance.engine_unavailable": "that upscaler isn't installed here. run `pnpm tools:upscaler`.",
  "error.enhance.not_needed": "this video is already at or above that resolution.",
  "error.enhance.not_video": "only videos can be upscaled.",
  "error.enhance.invalid": "invalid upscale options.",
  "error.enhance.already_running": "an upscale for this video is already queued or running.",
  "error.enhance.busy": "upscale queue is full. wait for current jobs to finish.",
  "error.enhance.rate_limited": "too many upscale requests. wait a minute and try again.",
  "error.enhance.failed": "upscaling failed. check the api log for the ffmpeg / Real-ESRGAN error.",
} as const;
export type EnhanceErrorCode = keyof typeof ENHANCE_ERRORS;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** below this short side a video counts as low-res and gets an "upscale" nudge in the UI */
export const LOW_RES_SHORT_SIDE = 720;

export const isLowRes = (width: number | null, height: number | null) =>
  Boolean(width && height && Math.min(width, height) < LOW_RES_SHORT_SIDE);

export interface UpscalePlan {
  width: number;
  height: number;
  shortSide: number;
  factor: number;
}

/** Output size for an upscale, keeping aspect ratio. */
export function planUpscale(width: number, height: number, target: EnhanceTarget = "auto", force = false): UpscalePlan | null {
  const short = Math.min(width, height);
  if (!short) return null;
  let wanted: number;
  if (target === "auto") {
    if (short >= 1080 && !force) return null;
    wanted = short < 720 ? 1080 : short < 1080 ? 1440 : 2160;
  } else {
    wanted = Number(target);
    if (wanted <= short && !force) return null;
  }
  const factor = wanted / short;
  return { width: even(width * factor), height: even(height * factor), shortSide: wanted, factor };
}

/** Rough seconds for an engine to process `frames` frames of a w×h source. */
export function estimateSeconds(engine: EnhanceEngineInfo, frames: number, width: number, height: number) {
  const scale = (width * height) / (640 * 360);
  return (frames * scale) / Math.max(0.01, engine.fpsAt360p);
}
