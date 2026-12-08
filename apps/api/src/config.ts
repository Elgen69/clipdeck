import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

for (const name of [".env.local", ".env"]) {
  const file = path.join(REPO_ROOT, name);
  if (fs.existsSync(file)) {
    try {
      process.loadEnvFile(file);
    } catch {
      /* malformed env file: ignore, defaults below apply */
    }
  }
}

const env = process.env;
const resolveFromRoot = (p: string) => (path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p));
const int = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : v === "true" || v === "1");

/** local = your own machine (trusts whoever reaches the port); public = shared internet instance. See docs/public-deployment.md */
const appMode: "local" | "public" = env.APP_MODE === "public" ? "public" : "local";
const isPublic = appMode === "public";

export const config = {
  version: "0.1.0",
  appMode,
  isPublic,
  host: env.API_HOST || "127.0.0.1",
  port: int(env.API_PORT, 9000),
  /** public base URL used in tunnel links; empty = derive from the request Host header */
  publicUrl: (env.API_URL || "").replace(/\/+$/, ""),
  ytdlp: env.YTDLP_BIN || "yt-dlp",
  ffmpeg: env.FFMPEG_BIN || "ffmpeg",
  ffprobe: env.FFPROBE_BIN || "ffprobe",
  maxConcurrent: Math.max(1, int(env.MAX_CONCURRENT_DOWNLOADS, 2)),
  /** seconds; 0 = no limit (cobalt's DURATION_LIMIT) */
  durationLimit: int(env.DURATION_LIMIT, isPublic ? 10_800 : 0),
  /** seconds a tunnel link stays valid (cobalt's TUNNEL_LIFESPAN) */
  tunnelLifespan: int(env.TUNNEL_LIFESPAN, 3600),
  /** optional `Authorization: Api-Key <key>` requirement for POST / */
  apiKey: env.API_KEY || "",
  mediaDir: resolveFromRoot(env.LOCAL_MEDIA_DIR || "./media"),
  dataDir: resolveFromRoot(env.DATA_DIR || "./data"),
  catalogPath: resolveFromRoot(env.CATALOG_SQLITE_PATH || "./data/catalog.db"),
  storageProvider: env.STORAGE_PROVIDER || "local",
  catalogProvider: env.CATALOG_DB_PROVIDER || "sqlite",
  vectorProvider: env.VECTOR_DB_PROVIDER || "none",
  tunnelSecret: env.TUNNEL_SECRET || crypto.randomBytes(32).toString("hex"),

  // ---- abuse limits (on by default in public mode) ----
  /** read the client IP from CF-Connecting-IP / X-Forwarded-For (only behind a proxy you control) */
  trustProxy: bool(env.TRUST_PROXY, false),
  /** requests per window per IP on POST / and other costly endpoints; 0 = off (cobalt's RATELIMIT_*) */
  rateLimitWindow: Math.max(1, int(env.RATELIMIT_WINDOW, 60)),
  rateLimitMax: int(env.RATELIMIT_MAX, isPublic ? 20 : 0),
  /** queued + running downloads per IP; 0 = unlimited */
  maxJobsPerClient: int(env.MAX_JOBS_PER_CLIENT, isPublic ? 3 : 0),
  /** yt-dlp's catch-all "generic" extractor fetches arbitrary URLs: off in public mode (SSRF) */
  allowGenericExtractor: bool(env.ALLOW_GENERIC_EXTRACTOR, !isPublic),
  /** max upload for the server remux / import endpoints, in MB */
  remuxMaxMb: int(env.REMUX_MAX_MB, isPublic ? 256 : 8192),
  /** max saved items in the catalog library (0 = unlimited) */
  libraryMaxItems: Math.max(0, int(env.LIBRARY_MAX_ITEMS, 200)),
  /** refuse new downloads below this much free disk, in MB; 0 = off */
  minFreeDiskMb: int(env.MIN_FREE_DISK_MB, isPublic ? 2048 : 0),
  /** server-side upscaler (`POST /api/media/:id/enhance`); turn off on shared/public instances */
  enhanceEnabled: bool(env.ENABLE_SERVER_ENHANCE, !isPublic),
  /** optional local ElevenLabs API key for voice matching (ignored in public mode; public users supply BYOK) */
  elevenlabsApiKey: isPublic ? "" : env.ELEVENLABS_API_KEY || "",
  /** Real-ESRGAN ncnn-vulkan binary, installed by `pnpm tools:upscaler` */
  realesrgan: resolveFromRoot(
    env.REALESRGAN_BIN || `./tools/realesrgan/realesrgan-ncnn-vulkan${process.platform === "win32" ? ".exe" : ""}`,
  ),
};

export const tmpDir = path.join(config.dataDir, "tmp");
export const thumbsDir = path.join(config.dataDir, "thumbs");
/** public mode: each download gets its own folder here, deleted when its tunnel expires */
export const ephemeralDir = path.join(config.mediaDir, ".public");
for (const dir of [config.mediaDir, config.dataDir, tmpDir, thumbsDir]) fs.mkdirSync(dir, { recursive: true });
