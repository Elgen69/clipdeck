import path from "node:path";
import type { ErrorCode, ResolvedRequest } from "@vpd/shared";
import { config, tmpDir } from "../config.js";
import { run } from "./proc.js";

import templates from "./filename-templates.json" with { type: "json" };

type Style = ResolvedRequest["filenameStyle"];
const TEMPLATES = templates.video as Record<Style, string>;
const AUDIO_TEMPLATES = templates.audio as Record<Style, string>;

export function formatArgs(r: ResolvedRequest): string[] {
  const args: string[] = [];
  const audioSel = r.youtubeDubLang
    ? `ba[language^=${r.youtubeDubLang}]/ba`
    : "ba[format_note*=original]/ba";

  if (r.downloadMode === "audio") {
    args.push("-f", `${audioSel}/b`, "-x", "--audio-format", r.audioFormat);
    if (r.audioFormat !== "best" && r.audioFormat !== "wav") args.push("--audio-quality", `${r.audioBitrate}K`);
    const audioSort: string[] = [];
    if (r.youtubeBetterAudio || r.tiktokFullAudio) audioSort.push("abr", "asr");
    if (r.youtubeHLS) audioSort.push("proto:m3u8");
    if (audioSort.length) args.push("-S", audioSort.join(","));
    if (!r.disableMetadata && ["mp3", "opus", "ogg", "best"].includes(r.audioFormat)) {
      args.push("--embed-thumbnail");
    }
  } else {
    const sort: string[] = [];
    if (r.videoQuality !== "max") sort.push(`res:${r.videoQuality}`);
    if (r.allowH265) {
      sort.push("vcodec:h265");
    }
    if (r.youtubeVideoCodec === "h264") sort.push("vcodec:h264", "ext:mp4:m4a");
    else if (r.youtubeVideoCodec === "av1") sort.push("vcodec:av01", "acodec:opus");
    else sort.push("vcodec:vp9", "acodec:opus");
    if (r.youtubeBetterAudio || r.tiktokFullAudio) sort.push("abr", "asr");
    if (r.youtubeHLS) sort.push("proto:m3u8");
    else sort.push("proto:https");

    const videoSel = r.allowH265 ? "bv*" : "bv*[vcodec!^=hev][vcodec!^=hvc]";
    if (r.downloadMode === "mute") {
      args.push("-f", r.allowH265 ? "bv*/b" : `${videoSel}/bv*/b`);
    } else {
      args.push("-f", r.allowH265 ? `bv*+(${audioSel})/bv*+ba/b` : `${videoSel}+(${audioSel})/bv*+ba/b`);
    }
    args.push("-S", sort.join(","));

    const container =
      r.youtubeVideoContainer !== "auto" ? r.youtubeVideoContainer : r.youtubeVideoCodec === "h264" ? "mp4" : "webm";
    args.push("--merge-output-format", container === "mkv" ? "mkv" : `${container}/mkv`);

    if (r.subtitleLang && !r.disableMetadata && (r.downloadMode === "auto" || r.downloadMode === "mute")) {
      args.push("--write-subs", "--sub-langs", `${r.subtitleLang}.*`, "--embed-subs");
    }
  }

  if (!r.disableMetadata) args.push("--embed-metadata");
  if (r.cookiesFromBrowser !== "none") args.push("--cookies-from-browser", r.cookiesFromBrowser);
  return args;
}

export function outputTemplate(r: ResolvedRequest) {
  return r.downloadMode === "audio" ? AUDIO_TEMPLATES[r.filenameStyle] : TEMPLATES[r.filenameStyle];
}

function baseArgs(r: ResolvedRequest, home = config.mediaDir): string[] {
  return [
    ...(config.allowGenericExtractor ? [] : ["--use-extractors", "default,-generic"]),
    "--no-playlist",
    "--color",
    "never",
    "--no-mtime",
    "--windows-filenames",
    "-P",
    home,
    "-P",
    `temp:${tmpDir}`,
    "-o",
    outputTemplate(r),
    ...formatArgs(r),
  ];
}

export const PROGRESS_PREFIX = "[vpd-progress] ";
export const FILE_PREFIX = "[vpd-file] ";

export function downloadArgs(r: ResolvedRequest, url: string, home?: string): string[] {
  return [
    ...baseArgs(r, home),
    "--newline",
    "--progress",
    "--progress-template",
    `download:${PROGRESS_PREFIX}%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s`,
    "--print",
    `after_move:${FILE_PREFIX}%(filepath)s`,
    "--",
    url,
  ];
}

export interface ProbeEntry {
  url: string;
  title: string;
  thumb?: string;
}

export interface ProbeResult {
  kind: "single" | "playlist";
  service: string;
  title: string;
  id: string;
  durationSec: number | null;
  isLive: boolean;
  filename: string;
  entries: ProbeEntry[];
}

export function classifyError(text: string): ErrorCode {
  const t = text.toLowerCase();
  if (t.includes("unsupported url")) return "error.api.link.unsupported";
  if (t.includes("private video") || t.includes("this video is private")) return "error.api.content.video.private";
  if (t.includes("confirm your age") || t.includes("age-restricted") || t.includes("age restricted"))
    return "error.api.content.video.age";
  if (t.includes("is live") || t.includes("live event") || t.includes("premieres in")) return "error.api.content.video.live";
  if (t.includes("not available in your country") || t.includes("geo restrict") || t.includes("geo-restrict"))
    return "error.api.content.video.region";
  if (t.includes("http error 429") || t.includes("too many requests")) return "error.api.fetch.rate";
  if (t.includes("no video formats") || t.includes("requested format is not available") || t.includes("no media"))
    return "error.api.fetch.empty";
  if (t.includes("video unavailable") || t.includes("has been removed") || t.includes("not available") || t.includes("http error 404"))
    return "error.api.content.video.unavailable";
  if (t.includes("timed out")) return "error.api.timed_out";
  if (t.includes("enoent") || t.includes("not recognized")) return "error.api.fetch.critical";
  return "error.api.fetch.fail";
}

interface PlaylistEntry {
  url?: string;
  webpage_url?: string;
  title?: string;
  id?: string;
  thumbnail?: string;
  thumbnails?: { url?: string }[];
}

const pickThumb = (x: Pick<PlaylistEntry, "thumbnail" | "thumbnails">) =>
  x.thumbnail ?? x.thumbnails?.filter((t) => t.url).at(-1)?.url;

export async function probe(r: ResolvedRequest): Promise<ProbeResult> {
  const res = await run(config.ytdlp, [...baseArgs(r), "-J", "--flat-playlist", "--no-warnings", "--", r.url], {
    timeoutMs: 90_000,
  });
  if (res.code !== 0) throw classifyError(res.stderr || res.stdout);

  let info: Record<string, any>;
  try {
    info = JSON.parse(res.stdout);
  } catch {
    throw "error.api.fetch.fail" satisfies ErrorCode;
  }

  const service = String(info.extractor_key ?? info.extractor ?? "unknown").toLowerCase().replace(/:.*$/, "");

  if (info._type === "playlist") {
    const entries: ProbeEntry[] = ((info.entries ?? []) as (PlaylistEntry | null)[])
      .filter((e): e is PlaylistEntry => Boolean(e && (e.url || e.webpage_url)))
      .slice(0, 100)
      .map((e) => ({ url: String(e.webpage_url ?? e.url), title: String(e.title ?? e.id ?? "item"), thumb: pickThumb(e) }));
    if (entries.length === 0) throw "error.api.fetch.empty" satisfies ErrorCode;
    return {
      kind: "playlist",
      service,
      title: String(info.title ?? "playlist"),
      id: String(info.id ?? ""),
      durationSec: null,
      isLive: false,
      filename: "",
      entries,
    };
  }

  const planned = info.requested_downloads?.[0]?.filename ?? info._filename ?? info.filename;
  let filename = path.basename(String(planned ?? `${info.title ?? "download"}.${info.ext ?? "mp4"}`));
  if (r.downloadMode === "audio" && r.audioFormat !== "best") {
    filename = filename.replace(/\.[^.]+$/, `.${r.audioFormat === "opus" ? "opus" : r.audioFormat}`);
  }

  return {
    kind: "single",
    service,
    title: String(info.title ?? info.id ?? "download"),
    id: String(info.id ?? ""),
    durationSec: typeof info.duration === "number" ? info.duration : null,
    isLive: info.is_live === true || info.live_status === "is_live",
    filename,
    entries: [],
  };
}
