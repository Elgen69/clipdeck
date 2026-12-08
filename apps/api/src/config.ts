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
    }
  }
}

const env = process.env;
const resolveFromRoot = (p: string) => (path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p));
const int = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : v === "true" || v === "1");

const appMode: "local" | "public" = env.APP_MODE === "public" ? "public" : "local";
const isPublic = appMode === "public";

export const config = {
  version: "0.1.0",
  appMode,
  isPublic,
  host: env.API_HOST || "127.0.0.1",
  port: int(env.API_PORT, 9000),
  publicUrl: (env.API_URL || "").replace(/\/+$/, ""),
  ytdlp: env.YTDLP_BIN || "yt-dlp",
  ffmpeg: env.FFMPEG_BIN || "ffmpeg",
  ffprobe: env.FFPROBE_BIN || "ffprobe",
  maxConcurrent: Math.max(1, int(env.MAX_CONCURRENT_DOWNLOADS, 2)),
  durationLimit: int(env.DURATION_LIMIT, isPublic ? 10_800 : 0),
  tunnelLifespan: int(env.TUNNEL_LIFESPAN, 3600),
  apiKey: env.API_KEY || "",
  mediaDir: resolveFromRoot(env.LOCAL_MEDIA_DIR || "./media"),
  dataDir: resolveFromRoot(env.DATA_DIR || "./data"),
  catalogPath: resolveFromRoot(env.CATALOG_SQLITE_PATH || "./data/catalog.db"),
  storageProvider: env.STORAGE_PROVIDER || "local",
  catalogProvider: env.CATALOG_DB_PROVIDER || "sqlite",
  vectorProvider: env.VECTOR_DB_PROVIDER || "none",
  tunnelSecret: env.TUNNEL_SECRET || crypto.randomBytes(32).toString("hex"),

  trustProxy: bool(env.TRUST_PROXY, false),
  rateLimitWindow: Math.max(1, int(env.RATELIMIT_WINDOW, 60)),
  rateLimitMax: int(env.RATELIMIT_MAX, isPublic ? 20 : 0),
  maxJobsPerClient: int(env.MAX_JOBS_PER_CLIENT, isPublic ? 3 : 0),
  allowGenericExtractor: bool(env.ALLOW_GENERIC_EXTRACTOR, !isPublic),
  remuxMaxMb: int(env.REMUX_MAX_MB, isPublic ? 256 : 8192),
  libraryMaxItems: Math.max(0, int(env.LIBRARY_MAX_ITEMS, 200)),
  minFreeDiskMb: int(env.MIN_FREE_DISK_MB, isPublic ? 2048 : 0),
  enhanceEnabled: bool(env.ENABLE_SERVER_ENHANCE, !isPublic),
  elevenlabsApiKey: isPublic ? "" : env.ELEVENLABS_API_KEY || "",
  previewEnabled: bool(env.ENABLE_PREVIEW, true),
  braveSearchApiKey: env.BRAVE_SEARCH_API_KEY || "",
  tavilyApiKey: env.TAVILY_API_KEY || "",
  searchApiMonthlyLimit: Math.max(0, int(env.SEARCH_API_MONTHLY_LIMIT, 950)),
  instagramCookiesFile: isPublic ? "" : resolveFromRoot(env.INSTAGRAM_TEST_COOKIES || "./data/cookies/instagram-test.txt"),
  realesrgan: resolveFromRoot(
    env.REALESRGAN_BIN || `./tools/realesrgan/realesrgan-ncnn-vulkan${process.platform === "win32" ? ".exe" : ""}`,
  ),
};

export const tmpDir = path.join(config.dataDir, "tmp");
export const thumbsDir = path.join(config.dataDir, "thumbs");
export const ephemeralDir = path.join(config.mediaDir, ".public");
for (const dir of [config.mediaDir, config.dataDir, tmpDir, thumbsDir]) fs.mkdirSync(dir, { recursive: true });
