/** extension: server-side upscaler (`/api/enhance/*`, `POST /api/media/:id/enhance`). */

export const ENHANCE_ENGINES = ["fast", "ai", "ai-best"] as const;
export type EnhanceEngine = (typeof ENHANCE_ENGINES)[number];

/** target short side in pixels ("1080" = 1080p for landscape, 1080 wide for portrait) */
export const ENHANCE_TARGETS = ["auto", "720", "1080", "1440", "2160"] as const;
export type EnhanceTarget = (typeof ENHANCE_TARGETS)[number];

export interface EnhanceRequest {
  engine?: EnhanceEngine;
  target?: EnhanceTarget;
  /** light temporal denoise before scaling (fast engine only; the AI models clean artifacts themselves) */
  denoise?: boolean;
  /** upscale even if the source is already at or above the target */
  force?: boolean;
}

export interface EnhanceEngineInfo {
  id: EnhanceEngine;
  label: string;
  available: boolean;
  /** why it's unavailable, or what it's good at */
  note: string;
  /** rough frames/second at 640x360 input; scales with pixel count */
  fpsAt360p: number;
}

export interface EnhanceCapabilities {
  enabled: boolean;
  engines: EnhanceEngineInfo[];
  /** ffmpeg encoder used for the output, e.g. h264_nvenc or libx264 */
  encoder: string;
  /** libplacebo (Vulkan GPU scaling) works */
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
  /** short side of the output, used in labels ("1080p") */
  shortSide: number;
  factor: number;
}

/**
 * Output size for an upscale, keeping aspect ratio. "auto" picks 1080 for anything under 720 and
 * 1440 for 720–1079; null means the source already meets the target (nothing to do unless forced).
 */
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
