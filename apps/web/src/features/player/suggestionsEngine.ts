import type { MediaItem } from "@vpd/shared";
import { listMedia, mediaThumbUrl } from "../../lib/api";

export type SuggestionReason = "next part" | "same channel" | "popular" | "in library" | "related";

export interface SuggestionItem {
  id: string;
  url: string;
  title: string;
  platform: string;
  uploader: string | null;
  thumb: string | null;
  durationSec: number | null;
  views: number | null;
  reason: SuggestionReason;
  score: number;
  /** Present when the item is already downloaded in the local library. */
  libraryMediaId?: string;
}

export interface SuggestionContext {
  title: string;
  platform: string;
  sourceUrl?: string | null;
  extractorId?: string | null;
  uploader?: string | null;
  filename?: string | null;
  currentMediaId?: string | null;
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "in", "on", "to", "for", "with", "by", "at", "from",
  "full", "series", "video", "hd", "mp4", "eng", "english", "sub", "subs", "subtitles", "short",
]);

function tokenize(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  return new Set(words);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractEpisodeNumber(title: string): number | null {
  const m = /\b(?:ep(?:isode)?|part|pt|ch(?:apter)?)\.?\s*#?(\d{1,4})\b/i.exec(title);
  return m ? Number(m[1]) : null;
}

/** Extracts a Dailymotion video ID (e.g. xc2hhzu / xc0jn9u) from metadata, URL, or filename. */
export function extractDailymotionId(ctx: SuggestionContext): string | null {
  if (ctx.platform.toLowerCase() === "dailymotion" && ctx.extractorId && /^x[a-z0-9]{5,10}$/i.test(ctx.extractorId)) {
    return ctx.extractorId;
  }
  if (ctx.sourceUrl) {
    const m = /(?:dailymotion\.com\/video\/|dai\.ly\/)([a-z0-9]{5,12})/i.exec(ctx.sourceUrl);
    if (m) return m[1];
  }
  const haystack = `${ctx.filename ?? ""} ${ctx.title}`;
  const bracket = /\[(x[a-z0-9]{5,10})\]/i.exec(haystack);
  if (bracket) return bracket[1];
  return null;
}

/** Deterministic ranking formula (zero AI/LLM calls). */
export function scoreCandidate(
  ctx: SuggestionContext,
  ctxTokens: Set<string>,
  ctxEp: number | null,
  cand: { title: string; uploader: string | null; views: number | null; inLibrary?: boolean },
): { score: number; reason: SuggestionReason } {
  const candTokens = tokenize(cand.title);
  const overlap = jaccard(ctxTokens, candTokens);

  const sameChannel =
    Boolean(ctx.uploader && cand.uploader) &&
    ctx.uploader!.trim().toLowerCase() === cand.uploader!.trim().toLowerCase();

  const candEp = extractEpisodeNumber(cand.title);
  const isNextPart = ctxEp !== null && candEp !== null && candEp === ctxEp + 1 && overlap >= 0.2;

  const viewsScore = cand.views && cand.views > 0 ? Math.min(1, Math.log10(cand.views + 1) / 6) : 0;

  let score =
    (isNextPart ? 0.42 : 0) +
    (sameChannel ? 0.25 : 0) +
    overlap * 0.25 +
    viewsScore * 0.15 +
    (cand.inLibrary ? 0.05 : 0);

  let reason: SuggestionReason = "related";
  if (cand.inLibrary) reason = "in library";
  else if (isNextPart) reason = "next part";
  else if (sameChannel && overlap >= 0.12) reason = "same channel";
  else if (cand.views && cand.views >= 2500) reason = "popular";
  else if (sameChannel) reason = "same channel";

  return { score: Math.round(score * 1000) / 1000, reason };
}

interface DmApiVideo {
  id: string;
  title?: string;
  thumbnail_360_url?: string;
  duration?: number;
  views_total?: number;
  "owner.screenname"?: string;
}

async function fetchDailymotionRelated(videoId: string, signal?: AbortSignal): Promise<DmApiVideo[]> {
  const fields = "id,title,thumbnail_360_url,duration,views_total,owner.screenname";
  const url = `https://api.dailymotion.com/video/${encodeURIComponent(videoId)}/related?fields=${fields}&limit=10`;
  const res = await fetch(url, { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as { list?: DmApiVideo[] };
  return Array.isArray(data.list) ? data.list : [];
}

/**
 * Fetches and ranks deterministic suggestions for the current media item.
 * Combines platform-native related APIs (e.g. Dailymotion public API) with
 * local library similarity so it works instantaneously with zero server cost.
 */
export async function getSuggestionsForMedia(ctx: SuggestionContext, signal?: AbortSignal): Promise<SuggestionItem[]> {
  const ctxTokens = tokenize(ctx.title);
  const ctxEp = extractEpisodeNumber(ctx.title);
  const results: SuggestionItem[] = [];
  const seenKeys = new Set<string>();

  const libraryItems: MediaItem[] = await listMedia().catch(() => []);
  const libraryByUrl = new Map<string, MediaItem>();
  const libraryByExtractor = new Map<string, MediaItem>();
  for (const item of libraryItems) {
    if (item.sourceUrl) libraryByUrl.set(item.sourceUrl, item);
    if (item.extractorId) libraryByExtractor.set(item.extractorId.toLowerCase(), item);
  }

  // 1. Dailymotion deterministic related feed (public CORS-enabled API)
  const dmId = extractDailymotionId(ctx);
  if (dmId) {
    seenKeys.add(`dm:${dmId.toLowerCase()}`);
    try {
      const related = await fetchDailymotionRelated(dmId, signal);
      for (const v of related) {
        const key = `dm:${v.id.toLowerCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const url = `https://www.dailymotion.com/video/${v.id}`;
        const existing = libraryByExtractor.get(v.id.toLowerCase()) ?? libraryByUrl.get(url);
        const title = v.title ?? v.id;
        const uploader = v["owner.screenname"] ?? null;
        const views = typeof v.views_total === "number" ? v.views_total : null;
        const ranked = scoreCandidate(ctx, ctxTokens, ctxEp, {
          title,
          uploader,
          views,
          inLibrary: Boolean(existing),
        });

        results.push({
          id: `dm-${v.id}`,
          url,
          title,
          platform: "dailymotion",
          uploader,
          thumb: v.thumbnail_360_url ?? null,
          durationSec: typeof v.duration === "number" ? v.duration : null,
          views,
          reason: ranked.reason,
          score: ranked.score,
          libraryMediaId: existing?.id,
        });
      }
    } catch {
      /* offline or aborted — fall through to library suggestions */
    }
  }

  // 2. Local library deterministic similarity matches
  for (const item of libraryItems) {
    if (ctx.currentMediaId && item.id === ctx.currentMediaId) continue;
    const key = item.extractorId ? `${item.platform}:${item.extractorId.toLowerCase()}` : `lib:${item.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const ranked = scoreCandidate(ctx, ctxTokens, ctxEp, {
      title: item.title,
      uploader: item.uploader,
      views: null,
      inLibrary: true,
    });
    const samePlatformBonus = item.platform === ctx.platform ? 0.08 : 0;

    results.push({
      id: `lib-${item.id}`,
      url: item.sourceUrl ?? "",
      title: item.title,
      platform: item.platform,
      uploader: item.uploader,
      thumb: item.width && item.height ? mediaThumbUrl(item.id) : null,
      durationSec: item.durationSec,
      views: null,
      reason: "in library",
      score: ranked.score + samePlatformBonus,
      libraryMediaId: item.id,
    });
  }

  return results.sort((a, b) => b.score - a.score).slice(0, 8);
}

export function formatViews(views: number | null): string {
  if (!views || views <= 0) return "";
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}K views`;
  return `${views} views`;
}
