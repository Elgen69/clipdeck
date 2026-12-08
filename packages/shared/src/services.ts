/**
 * Services shown in the "supported services" list. Extraction is done by yt-dlp,
 * which supports far more sites; this is the curated, tested-first set.
 */
export const FEATURED_SERVICES = [
  "bilibili",
  "bluesky",
  "dailymotion",
  "facebook",
  "instagram",
  "loom",
  "ok",
  "pinterest",
  "newgrounds",
  "reddit",
  "rutube",
  "snapchat",
  "soundcloud",
  "streamable",
  "tiktok",
  "tumblr",
  "twitch clips",
  "twitter",
  "vimeo",
  "vk",
  "youtube",
] as const;

const HOST_TO_SERVICE: [RegExp, string][] = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, "youtube"],
  [/(^|\.)tiktok\.com$/, "tiktok"],
  [/(^|\.)instagram\.com$/, "instagram"],
  [/(^|\.)(twitter|x)\.com$/, "twitter"],
  [/(^|\.)dailymotion\.com$|(^|\.)dai\.ly$/, "dailymotion"],
  [/(^|\.)facebook\.com$|(^|\.)fb\.watch$/, "facebook"],
  [/(^|\.)reddit\.com$|(^|\.)redd\.it$/, "reddit"],
  [/(^|\.)vimeo\.com$/, "vimeo"],
  [/(^|\.)soundcloud\.com$/, "soundcloud"],
  [/(^|\.)twitch\.tv$/, "twitch"],
  [/(^|\.)bilibili\.(com|tv)$|(^|\.)b23\.tv$/, "bilibili"],
  [/(^|\.)bsky\.app$/, "bluesky"],
  [/(^|\.)pinterest\.[a-z.]+$|(^|\.)pin\.it$/, "pinterest"],
  [/(^|\.)tumblr\.com$/, "tumblr"],
  [/(^|\.)vk\.(com|ru)$|(^|\.)vkvideo\.ru$/, "vk"],
  [/(^|\.)ok\.ru$/, "ok"],
  [/(^|\.)rutube\.ru$/, "rutube"],
  [/(^|\.)streamable\.com$/, "streamable"],
  [/(^|\.)snapchat\.com$/, "snapchat"],
  [/(^|\.)loom\.com$/, "loom"],
  [/(^|\.)newgrounds\.com$/, "newgrounds"],
];

/** Best-effort service name from a URL (falls back to the bare hostname). */
export function serviceFromUrl(raw: string): string {
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
    for (const [re, name] of HOST_TO_SERVICE) if (re.test(host)) return name;
    return host.split(".").slice(-2, -1)[0] ?? host;
  } catch {
    return "unknown";
  }
}
