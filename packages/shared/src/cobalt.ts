import { ENHANCE_ERRORS } from "./enhance.js";
import { VOICE_ERRORS } from "./voice.js";
/**
 * cobalt-compatible API contract.
 *
 * Field names, enum values and defaults mirror cobalt's public API spec
 * (imputnet/cobalt docs/api.md), so any cobalt client can talk to apps/api.
 * Our own additions are marked "extension" and are ignored by cobalt itself.
 */

export const DOWNLOAD_MODES = ["auto", "audio", "mute"] as const;
export const VIDEO_QUALITIES = ["max", "4320", "2160", "1440", "1080", "720", "480", "360", "240", "144"] as const;
export const AUDIO_FORMATS = ["best", "mp3", "ogg", "wav", "opus"] as const;
export const AUDIO_BITRATES = ["320", "256", "128", "96", "64", "8"] as const;
export const FILENAME_STYLES = ["classic", "pretty", "basic", "nerdy"] as const;
export const LOCAL_PROCESSING_MODES = ["disabled", "preferred", "forced"] as const;
export const YOUTUBE_VIDEO_CODECS = ["h264", "av1", "vp9"] as const;
export const YOUTUBE_VIDEO_CONTAINERS = ["auto", "mp4", "webm", "mkv"] as const;
/** extension: browsers yt-dlp can read login cookies from */
export const COOKIE_BROWSERS = ["none", "chrome", "edge", "firefox", "brave", "opera", "vivaldi"] as const;

export type DownloadMode = (typeof DOWNLOAD_MODES)[number];
export type VideoQuality = (typeof VIDEO_QUALITIES)[number];
export type AudioFormat = (typeof AUDIO_FORMATS)[number];
export type AudioBitrate = (typeof AUDIO_BITRATES)[number];
export type FilenameStyle = (typeof FILENAME_STYLES)[number];
export type LocalProcessing = (typeof LOCAL_PROCESSING_MODES)[number];
export type YoutubeVideoCodec = (typeof YOUTUBE_VIDEO_CODECS)[number];
export type YoutubeVideoContainer = (typeof YOUTUBE_VIDEO_CONTAINERS)[number];
export type CookieBrowser = (typeof COOKIE_BROWSERS)[number];

/** Body of `POST /`. Only `url` is required. */
export interface CobaltRequest {
  url: string;
  audioBitrate?: AudioBitrate;
  audioFormat?: AudioFormat;
  downloadMode?: DownloadMode;
  filenameStyle?: FilenameStyle;
  videoQuality?: VideoQuality;
  disableMetadata?: boolean;
  alwaysProxy?: boolean;
  localProcessing?: LocalProcessing;
  /** ISO 639-1 */
  subtitleLang?: string;
  youtubeVideoCodec?: YoutubeVideoCodec;
  youtubeVideoContainer?: YoutubeVideoContainer;
  /** ISO 639-1 */
  youtubeDubLang?: string;
  convertGif?: boolean;
  allowH265?: boolean;
  tiktokFullAudio?: boolean;
  youtubeBetterAudio?: boolean;
  youtubeHLS?: boolean;
  /** extension: pass login cookies from a local browser to yt-dlp */
  cookiesFromBrowser?: CookieBrowser;
  /** extension: losslessly remux fragmented MP4s so they seek (default true) */
  remuxFragmented?: boolean;
}

export type ResolvedRequest = Required<Omit<CobaltRequest, "subtitleLang" | "youtubeDubLang">> &
  Pick<CobaltRequest, "subtitleLang" | "youtubeDubLang">;

/** cobalt's documented defaults (plus ours for the extensions). */
export const COBALT_DEFAULTS: Omit<ResolvedRequest, "url"> = {
  audioBitrate: "128",
  audioFormat: "mp3",
  downloadMode: "auto",
  filenameStyle: "basic",
  videoQuality: "1080",
  disableMetadata: false,
  alwaysProxy: false,
  localProcessing: "disabled",
  youtubeVideoCodec: "h264",
  youtubeVideoContainer: "auto",
  convertGif: true,
  allowH265: false,
  tiktokFullAudio: false,
  youtubeBetterAudio: false,
  youtubeHLS: false,
  cookiesFromBrowser: "none",
  remuxFragmented: true,
};

// ---------- responses of POST / ----------

export interface TunnelResponse {
  status: "tunnel" | "redirect";
  url: string;
  filename: string;
}

export interface LocalProcessingResponse {
  status: "local-processing";
  type: "merge" | "mute" | "audio" | "gif" | "remux";
  service: string;
  tunnel: string[];
  output: {
    type: string;
    filename: string;
    metadata?: Partial<
      Record<
        | "album"
        | "composer"
        | "genre"
        | "copyright"
        | "title"
        | "artist"
        | "album_artist"
        | "track"
        | "date"
        | "sublanguage",
        string
      >
    >;
    subtitles: boolean;
  };
  audio?: { copy: boolean; format: string; bitrate: string; cover?: boolean; cropCover?: boolean };
  isHLS?: boolean;
}

export interface PickerItem {
  type: "photo" | "video" | "gif";
  url: string;
  thumb?: string;
  /** extension: entry title, for nicer pickers */
  title?: string;
}

export interface PickerResponse {
  status: "picker";
  audio?: string;
  audioFilename?: string;
  picker: PickerItem[];
}

export interface ErrorResponse {
  status: "error";
  error: {
    code: ErrorCode | string;
    context?: { service?: string; limit?: number };
  };
}

export type CobaltResponse = TunnelResponse | LocalProcessingResponse | PickerResponse | ErrorResponse;

/** `GET /` */
export interface InstanceInfo {
  cobalt: {
    version: string;
    url: string;
    /** unix ms, as a string */
    startTime: string;
    turnstileSitekey?: string;
    services: string[];
  };
  git: { commit: string; branch: string; remote: string };
  /** extension: what this instance offers (cobalt clients ignore it) */
  vpd?: InstanceFeatures;
}

export interface InstanceFeatures {
  mode: "local" | "public";
  /** server library + player + /api/media */
  library: boolean;
  /** server-side upscaler (public instances upscale on the visitor's GPU instead) */
  serverEnhance: boolean;
  /** cookiesFromBrowser is honoured */
  cookies: boolean;
}

/** `POST /session` */
export interface SessionResponse {
  token: string;
  exp: number;
}

export const ERROR_CODES = [
  "error.api.invalid_body",
  "error.api.link.invalid",
  "error.api.link.unsupported",
  "error.api.fetch.fail",
  "error.api.fetch.critical",
  "error.api.fetch.empty",
  "error.api.fetch.rate",
  "error.api.fetch.short_link",
  "error.api.content.too_long",
  "error.api.content.video.unavailable",
  "error.api.content.video.live",
  "error.api.content.video.private",
  "error.api.content.video.age",
  "error.api.content.video.region",
  "error.api.content.post.unavailable",
  "error.api.auth.key.missing",
  "error.api.auth.key.invalid",
  "error.api.auth.jwt.missing",
  "error.api.auth.not_configured",
  "error.api.timed_out",
  "error.api.unreachable",
  "error.api.rate_exceeded",
  "error.api.capacity",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Human-readable messages for the UI. */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  "error.api.invalid_body": "the request was malformed. try reloading the page.",
  "error.api.link.invalid": "that doesn't look like a valid link.",
  "error.api.link.unsupported": "this site isn't supported yet, or the link isn't a media page.",
  "error.api.fetch.fail": "couldn't fetch the media. the site may have blocked the request; try again in a bit.",
  "error.api.fetch.critical": "the downloader crashed while fetching. check that yt-dlp and ffmpeg are installed.",
  "error.api.fetch.empty": "no downloadable media was found at this link.",
  "error.api.fetch.rate": "the site is rate limiting requests. wait a minute and try again.",
  "error.api.fetch.short_link": "couldn't expand this short link. try the full url.",
  "error.api.content.too_long": "this media is longer than the instance's duration limit.",
  "error.api.content.video.unavailable": "this video is unavailable or was removed.",
  "error.api.content.video.live": "live streams can't be downloaded until they end.",
  "error.api.content.video.private": "this video is private.",
  "error.api.content.video.age": "this video is age restricted. set a cookies browser in settings → advanced.",
  "error.api.content.video.region": "this video is blocked in your region.",
  "error.api.content.post.unavailable": "this post is unavailable or was removed.",
  "error.api.auth.key.missing": "this instance requires an api key.",
  "error.api.auth.key.invalid": "the api key is invalid.",
  "error.api.auth.jwt.missing": "this instance requires a session token.",
  "error.api.auth.not_configured": "sessions aren't configured on this instance.",
  "error.api.timed_out": "the request timed out. try again.",
  "error.api.unreachable": "can't reach the api. is it running? (pnpm dev)",
  "error.api.rate_exceeded": "you're making too many requests. wait a bit and try again.",
  "error.api.capacity": "this instance is at capacity right now. try again in a few minutes.",
};

export function errorMessage(code: string): string {
  return (
    (ERROR_MESSAGES as Record<string, string>)[code] ??
    (ENHANCE_ERRORS as Record<string, string>)[code] ??
    (VOICE_ERRORS as Record<string, string>)[code] ??
    code
  );
}

type ParseResult = { ok: true; value: ResolvedRequest } | { ok: false; code: ErrorCode };

const ENUMS: Partial<Record<keyof CobaltRequest, readonly string[]>> = {
  audioBitrate: AUDIO_BITRATES,
  audioFormat: AUDIO_FORMATS,
  downloadMode: DOWNLOAD_MODES,
  filenameStyle: FILENAME_STYLES,
  videoQuality: VIDEO_QUALITIES,
  localProcessing: LOCAL_PROCESSING_MODES,
  youtubeVideoCodec: YOUTUBE_VIDEO_CODECS,
  youtubeVideoContainer: YOUTUBE_VIDEO_CONTAINERS,
  cookiesFromBrowser: COOKIE_BROWSERS,
};
const BOOLS: (keyof CobaltRequest)[] = [
  "disableMetadata",
  "alwaysProxy",
  "convertGif",
  "allowH265",
  "tiktokFullAudio",
  "youtubeBetterAudio",
  "youtubeHLS",
  "remuxFragmented",
];

/** Validates a `POST /` body the way cobalt does: unknown values are rejected. */
export function parseCobaltRequest(body: unknown): ParseResult {
  if (!body || typeof body !== "object") return { ok: false, code: "error.api.invalid_body" };
  const b = body as Record<string, unknown>;
  if (typeof b.url !== "string" || !b.url.trim()) return { ok: false, code: "error.api.link.invalid" };

  let url: URL;
  try {
    url = new URL(b.url.trim());
  } catch {
    return { ok: false, code: "error.api.link.invalid" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, code: "error.api.link.invalid" };

  const out: Record<string, unknown> = { ...COBALT_DEFAULTS, url: url.toString() };
  for (const [key, allowed] of Object.entries(ENUMS)) {
    const v = b[key];
    if (v === undefined) continue;
    if (typeof v !== "string" || !allowed!.includes(v)) return { ok: false, code: "error.api.invalid_body" };
    out[key] = v;
  }
  for (const key of BOOLS) {
    const v = b[key];
    if (v === undefined) continue;
    if (typeof v !== "boolean") return { ok: false, code: "error.api.invalid_body" };
    out[key] = v;
  }
  for (const key of ["subtitleLang", "youtubeDubLang"] as const) {
    const v = b[key];
    if (v === undefined || v === "" || v === "none") continue;
    if (typeof v !== "string" || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(v)) {
      return { ok: false, code: "error.api.invalid_body" };
    }
    out[key] = v;
  }
  return { ok: true, value: out as ResolvedRequest };
}
