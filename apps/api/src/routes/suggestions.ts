import type { IncomingMessage, ServerResponse } from "node:http";
import type { MediaItem, SearchResult, SearchSource } from "@vpd/shared";
import { config } from "../config.js";
import { isPublicUrl, rateLimit } from "../guard.js";
import { sendJson } from "../http.js";
import { search } from "../media/search.js";
import { stores } from "../storage/adapters.js";
import { baseUrl } from "./download.js";

export type SuggestionReason =
  | "same channel"
  | "up next"
  | "next part"
  | "popular"
  | "in library"
  | "cross-site"
  | "related"
  | "search";

export type SuggestionScope = "smart" | "channel" | "all";

export interface ApiSuggestionItem {
  id: string;
  url: string;
  title: string;
  platform: string;
  uploader: string | null;
  thumb: string | null;
  durationSec: number | null;
  views: number | null;
  vertical: boolean;
  reason: SuggestionReason;
  score: number;
  libraryMediaId?: string;
}

export interface ApiSuggestionsResponse {
  items: ApiSuggestionItem[];
  page: number;
  hasMore: boolean;
  total: number;
  scope: SuggestionScope;
  resolvedChannel: string | null;
  resolvedPlatform: string;
}

interface RawCandidate {
  id: string;
  url: string;
  title: string;
  platform: string;
  uploader: string | null;
  channelId?: string | null;
  thumb: string | null;
  durationSec: number | null;
  views: number | null;
  vertical: boolean;
  origin: "channel" | "upnext" | "search" | "cross" | "library";
  originRank: number;
  libraryMediaId?: string;
}

type JsonObject = Record<string, unknown>;

function asObj(v: unknown): JsonObject | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : null;
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function asStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function getPath(root: unknown, ...keys: string[]): unknown {
  let cur: unknown = root;
  for (const k of keys) {
    const o = asObj(cur);
    if (!o) return undefined;
    cur = o[k];
  }
  return cur;
}

const PAGE_SIZE = 8;
const CACHE_TTL_MS = 15 * 60_000;
const YT_CONTEXT = {
  client: {
    clientName: "WEB",
    clientVersion: "2.20250101.00.00",
    hl: "en",
    gl: "US",
  },
};
const YT_HEADERS = {
  "Content-Type": "application/json",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

const poolCache = new Map<string, { at: number; items: ApiSuggestionItem[]; resolvedChannel: string | null; resolvedPlatform: string }>();
const ytNextCache = new Map<string, { at: number; ownerName: string | null; channelId: string | null; related: RawCandidate[] }>();
const ytChannelCache = new Map<string, { at: number; items: RawCandidate[] }>();
const dmCache = new Map<string, { at: number; ownerName: string | null; items: RawCandidate[] }>();

setInterval(() => {
  const now = Date.now();
  for (const m of [poolCache, ytNextCache, ytChannelCache, dmCache] as Map<string, { at: number }>[]) {
    for (const [k, v] of m) if (now - v.at > CACHE_TTL_MS) m.delete(k);
  }
}, 60_000).unref();

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "in", "on", "to", "for", "with", "by", "at", "from", "is", "are", "was", "were",
  "it", "this", "that", "how", "why", "what", "when", "who", "you", "your", "my", "our", "his", "her", "their",
  "full", "series", "video", "hd", "4k", "mp4", "eng", "english", "sub", "subs", "subtitles", "short", "shorts",
  "official", "original", "clip", "clips", "new", "best",
]);

function normalizeTitle(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return normalizeTitle(text)
    .split(" ")
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

function bigrams(tokens: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < tokens.length - 1; i++) out.add(`${tokens[i]} ${tokens[i + 1]}`);
  return out;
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

export function extractYouTubeId(input: { url?: string; extractorId?: string; platform?: string; filename?: string }): string | null {
  if (input.platform?.toLowerCase() === "youtube" && input.extractorId && /^[A-Za-z0-9_-]{11}$/.test(input.extractorId)) {
    return input.extractorId;
  }
  if (input.url) {
    const m =
      /(?:youtube\.com\/(?:watch\?.*?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i.exec(input.url);
    if (m) return m[1];
  }
  if (input.filename) {
    const m = /\[([A-Za-z0-9_-]{11})\]/.exec(input.filename);
    if (m && input.platform?.toLowerCase() === "youtube") return m[1];
  }
  return null;
}

export function extractDailymotionId(input: { url?: string; extractorId?: string; platform?: string; filename?: string; title?: string }): string | null {
  if (input.platform?.toLowerCase() === "dailymotion" && input.extractorId && /^x[a-z0-9]{5,10}$/i.test(input.extractorId)) {
    return input.extractorId;
  }
  if (input.url) {
    const m = /(?:dailymotion\.com\/video\/|dai\.ly\/)([a-z0-9]{5,12})/i.exec(input.url);
    if (m) return m[1];
  }
  const hay = `${input.filename ?? ""} ${input.title ?? ""}`;
  const b = /\[(x[a-z0-9]{5,10})\]/i.exec(hay);
  if (b) return b[1];
  return null;
}

function parseDurationText(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!/^\d+(?::\d{2}){1,2}$/.test(cleaned)) return null;
  const parts = cleaned.split(":").map(Number);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function parseCompactCount(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const m = /([\d,.]+)\s*([KMB])?/i.exec(raw);
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const suffix = (m[2] ?? "").toUpperCase();
  const mult = suffix === "B" ? 1_000_000_000 : suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1;
  return Math.round(base * mult);
}

function parseLockupViewModel(
  lm: unknown,
  fallbackUploader: string | null,
  fallbackChannelId: string | null,
  origin: RawCandidate["origin"],
  rank: number,
): RawCandidate | null {
  const root = asObj(lm);
  if (!root) return null;
  const id = asStr(root.contentId);
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const contentType = asStr(root.contentType);
  if (contentType && contentType !== "LOCKUP_CONTENT_TYPE_VIDEO" && contentType !== "LOCKUP_CONTENT_TYPE_SHORT") {
    return null;
  }

  const title = asStr(getPath(root, "metadata", "lockupMetadataViewModel", "title", "content"))?.trim() ?? null;
  if (!title) return null;

  const rows = asArr(
    getPath(root, "metadata", "lockupMetadataViewModel", "metadata", "contentMetadataViewModel", "metadataRows"),
  );
  let uploader: string | null = fallbackUploader;
  let views: number | null = null;
  for (const row of rows) {
    const parts = asArr(getPath(row, "metadataParts"));
    for (const part of parts) {
      const txt = asStr(getPath(part, "text", "content"))?.trim() ?? "";
      const acc = asStr(getPath(part, "accessibilityLabel")) ?? "";
      if (!txt) continue;
      if (/views?/i.test(txt) || /views?/i.test(acc)) {
        const parsed = parseCompactCount(txt);
        if (parsed !== null) views = parsed;
      } else if (!uploader && !/ago$/i.test(txt) && !/^live$/i.test(txt) && !/watching/i.test(txt)) {
        uploader = txt;
      }
    }
  }

  let durationSec: number | null = null;
  let isShort = contentType === "LOCKUP_CONTENT_TYPE_SHORT";
  const overlays = asArr(getPath(root, "contentImage", "thumbnailViewModel", "overlays"));
  for (const ov of overlays) {
    const badges = asArr(getPath(ov, "thumbnailBottomOverlayViewModel", "badges"));
    for (const b of badges) {
      const text = asStr(getPath(b, "thumbnailBadgeViewModel", "text"));
      if (text) {
        if (/shorts/i.test(text)) isShort = true;
        const d = parseDurationText(text);
        if (d !== null) durationSec = d;
      }
    }
  }

  const webUrl =
    asStr(
      getPath(
        root,
        "rendererContext",
        "commandContext",
        "onTap",
        "innertubeCommand",
        "commandMetadata",
        "webCommandMetadata",
        "url",
      ),
    ) ?? "";
  if (webUrl.startsWith("/shorts/")) isShort = true;

  const sources = asArr(getPath(root, "contentImage", "thumbnailViewModel", "image", "sources"));
  const lastSourceUrl = asStr(getPath(sources.at(-1), "url"));
  const thumb = lastSourceUrl ?? `https://i.ytimg.com/vi/${id}/${isShort ? "oar2" : "hqdefault"}.jpg`;

  return {
    id: `yt-${id}`,
    url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
    title,
    platform: "youtube",
    uploader,
    channelId: fallbackChannelId,
    thumb,
    durationSec,
    views,
    vertical: isShort || (durationSec !== null && durationSec <= 65),
    origin,
    originRank: rank,
  };
}

function parseShortsLockup(
  sl: unknown,
  uploader: string | null,
  channelId: string | null,
  origin: RawCandidate["origin"],
  rank: number,
): RawCandidate | null {
  const root = asObj(sl);
  if (!root) return null;
  const entityId = asStr(root.entityId);
  const id =
    asStr(getPath(root, "onTap", "innertubeCommand", "reelWatchEndpoint", "videoId")) ??
    (entityId ? entityId.replace(/^shorts-shelf-item-/, "") : null);
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;

  const accText = asStr(root.accessibilityText);
  const title =
    asStr(getPath(root, "overlayMetadata", "primaryText", "content"))?.trim() ??
    (accText ? accText.split(",")[0].trim() : null);
  if (!title) return null;

  const views = parseCompactCount(asStr(getPath(root, "overlayMetadata", "secondaryText", "content")));
  const thumbSources = asArr(getPath(root, "thumbnailViewModel", "thumbnailViewModel", "image", "sources"));
  const reelThumbs = asArr(getPath(root, "onTap", "innertubeCommand", "reelWatchEndpoint", "thumbnail", "thumbnails"));
  const thumb =
    asStr(getPath(thumbSources[0], "url")) ??
    asStr(getPath(reelThumbs[0], "url")) ??
    `https://i.ytimg.com/vi/${id}/oar2.jpg`;

  return {
    id: `yt-${id}`,
    url: `https://www.youtube.com/shorts/${id}`,
    title,
    platform: "youtube",
    uploader,
    channelId,
    thumb,
    durationSec: 60,
    views,
    vertical: true,
    origin,
    originRank: rank,
  };
}

function parseCompactVideoRenderer(
  cvr: unknown,
  origin: RawCandidate["origin"],
  rank: number,
): RawCandidate | null {
  const root = asObj(cvr);
  if (!root) return null;
  const id = asStr(root.videoId);
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;

  const titleRuns = asArr(getPath(root, "title", "runs"))
    .map((r) => asStr(getPath(r, "text")) ?? "")
    .join("");
  const title = (asStr(getPath(root, "title", "simpleText")) ?? titleRuns).trim();
  if (!title) return null;

  const longRun = asArr(getPath(root, "longBylineText", "runs"))[0];
  const shortRun = asArr(getPath(root, "shortBylineText", "runs"))[0];
  const uploader = asStr(getPath(longRun, "text")) ?? asStr(getPath(shortRun, "text")) ?? null;
  const channelId = asStr(getPath(longRun, "navigationEndpoint", "browseEndpoint", "browseId")) ?? null;
  const durationSec = parseDurationText(asStr(getPath(root, "lengthText", "simpleText")));
  const views = parseCompactCount(
    asStr(getPath(root, "shortViewCountText", "simpleText")) ?? asStr(getPath(root, "viewCountText", "simpleText")),
  );
  const thumbs = asArr(getPath(root, "thumbnail", "thumbnails"));
  const thumb = asStr(getPath(thumbs.at(-1), "url")) ?? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const isShort = Boolean(getPath(root, "navigationEndpoint", "reelWatchEndpoint"));

  return {
    id: `yt-${id}`,
    url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
    title,
    platform: "youtube",
    uploader,
    channelId,
    thumb,
    durationSec,
    views,
    vertical: isShort,
    origin,
    originRank: rank,
  };
}

async function fetchYouTubeNext(videoId: string): Promise<{
  ownerName: string | null;
  channelId: string | null;
  related: RawCandidate[];
}> {
  const hit = ytNextCache.get(videoId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;

  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/next?prettyPrint=false", {
      method: "POST",
      headers: YT_HEADERS,
      body: JSON.stringify({ context: YT_CONTEXT, videoId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ownerName: null, channelId: null, related: [] };
    const j: unknown = await res.json();

    const prim = asArr(getPath(j, "contents", "twoColumnWatchNextResults", "results", "results", "contents"));
    const secInfo = prim.find((c) => Boolean(getPath(c, "videoSecondaryInfoRenderer")));
    const ownerRenderer = getPath(secInfo, "videoSecondaryInfoRenderer", "owner", "videoOwnerRenderer");
    const ownerName = asStr(getPath(asArr(getPath(ownerRenderer, "title", "runs"))[0], "text")) ?? null;
    const channelId = asStr(getPath(ownerRenderer, "navigationEndpoint", "browseEndpoint", "browseId")) ?? null;

    const sec = asArr(
      getPath(j, "contents", "twoColumnWatchNextResults", "secondaryResults", "secondaryResults", "results"),
    );
    const related: RawCandidate[] = [];
    let rank = 0;

    for (const entry of sec) {
      const obj = asObj(entry);
      if (!obj) continue;
      if (obj.lockupViewModel) {
        const parsed = parseLockupViewModel(obj.lockupViewModel, null, null, "upnext", rank++);
        if (parsed) related.push(parsed);
      } else if (obj.compactVideoRenderer) {
        const parsed = parseCompactVideoRenderer(obj.compactVideoRenderer, "upnext", rank++);
        if (parsed) related.push(parsed);
      } else if (obj.reelShelfRenderer) {
        const reelItems = asArr(getPath(obj.reelShelfRenderer, "items"));
        for (const ri of reelItems) {
          const sl = getPath(ri, "shortsLockupViewModel");
          if (sl) {
            const parsed = parseShortsLockup(sl, null, null, "upnext", rank++);
            if (parsed) related.push(parsed);
          }
        }
      }
    }

    const out = { at: Date.now(), ownerName, channelId, related };
    ytNextCache.set(videoId, out);
    return out;
  } catch {
    return { ownerName: null, channelId: null, related: [] };
  }
}

async function fetchYouTubeChannelTab(
  channelId: string,
  ownerName: string | null,
  tab: "shorts" | "videos",
): Promise<RawCandidate[]> {
  const key = `${channelId}:${tab}`;
  const hit = ytChannelCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.items;

  const params = tab === "shorts" ? "EgZzaG9ydHPyBgUKA5oBAA==" : "EgZ2aWRlb3PyBgQKAjoA";
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", {
      method: "POST",
      headers: YT_HEADERS,
      body: JSON.stringify({ context: YT_CONTEXT, browseId: channelId, params }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const j: unknown = await res.json();
    const tabs = asArr(getPath(j, "contents", "twoColumnBrowseResultsRenderer", "tabs"));
    const selected = tabs.find((t) => Boolean(getPath(t, "tabRenderer", "selected")));
    const grid = asArr(getPath(selected, "tabRenderer", "content", "richGridRenderer", "contents"));

    const items: RawCandidate[] = [];
    let rank = 0;
    for (const row of grid) {
      const content = asObj(getPath(row, "richItemRenderer", "content"));
      if (!content) continue;
      let parsed: RawCandidate | null = null;
      if (content.shortsLockupViewModel) {
        parsed = parseShortsLockup(content.shortsLockupViewModel, ownerName, channelId, "channel", rank++);
      } else if (content.lockupViewModel) {
        parsed = parseLockupViewModel(content.lockupViewModel, ownerName, channelId, "channel", rank++);
      } else if (content.videoRenderer) {
        parsed = parseCompactVideoRenderer(content.videoRenderer, "channel", rank++);
        if (parsed && !parsed.uploader) parsed.uploader = ownerName;
      }
      if (parsed) items.push(parsed);
      if (items.length >= 24) break;
    }

    ytChannelCache.set(key, { at: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}

interface DmApiVideo {
  id: string;
  title?: string;
  thumbnail_360_url?: string;
  duration?: number;
  views_total?: number;
  "owner.screenname"?: string;
  owner?: string;
}

async function fetchDailymotionPool(videoId: string): Promise<{ ownerName: string | null; items: RawCandidate[] }> {
  const hit = dmCache.get(videoId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;

  const fields = "id,title,thumbnail_360_url,duration,views_total,owner,owner.screenname";
  const items: RawCandidate[] = [];
  let ownerName: string | null = null;

  try {
    const [metaRes, relRes] = await Promise.all([
      fetch(`https://api.dailymotion.com/video/${encodeURIComponent(videoId)}?fields=owner,owner.screenname`, {
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null),
      fetch(`https://api.dailymotion.com/video/${encodeURIComponent(videoId)}/related?fields=${fields}&limit=24`, {
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null),
    ]);

    let ownerId: string | null = null;
    if (metaRes?.ok) {
      const meta = (await metaRes.json()) as { owner?: string; "owner.screenname"?: string };
      ownerId = typeof meta.owner === "string" ? meta.owner : null;
      ownerName = typeof meta["owner.screenname"] === "string" ? meta["owner.screenname"] : null;
    }

    if (ownerId) {
      const chRes = await fetch(
        `https://api.dailymotion.com/user/${encodeURIComponent(ownerId)}/videos?fields=${fields}&limit=16`,
        { signal: AbortSignal.timeout(8_000) },
      ).catch(() => null);
      if (chRes?.ok) {
        const chData = (await chRes.json()) as { list?: DmApiVideo[] };
        (chData.list ?? []).forEach((v, idx) => {
          items.push({
            id: `dm-${v.id}`,
            url: `https://www.dailymotion.com/video/${v.id}`,
            title: v.title ?? v.id,
            platform: "dailymotion",
            uploader: v["owner.screenname"] ?? ownerName,
            thumb: v.thumbnail_360_url ?? null,
            durationSec: typeof v.duration === "number" ? v.duration : null,
            views: typeof v.views_total === "number" ? v.views_total : null,
            vertical: false,
            origin: "channel",
            originRank: idx,
          });
        });
      }
    }

    if (relRes?.ok) {
      const relData = (await relRes.json()) as { list?: DmApiVideo[] };
      (relData.list ?? []).forEach((v, idx) => {
        items.push({
          id: `dm-${v.id}`,
          url: `https://www.dailymotion.com/video/${v.id}`,
          title: v.title ?? v.id,
          platform: "dailymotion",
          uploader: v["owner.screenname"] ?? null,
          thumb: v.thumbnail_360_url ?? null,
          durationSec: typeof v.duration === "number" ? v.duration : null,
          views: typeof v.views_total === "number" ? v.views_total : null,
          vertical: false,
          origin: "upnext",
          originRank: idx,
        });
      });
    }
  } catch {
    return { ownerName, items };
  }

  const out = { at: Date.now(), ownerName, items };
  dmCache.set(videoId, out);
  return out;
}

function fromSearchResults(results: SearchResult[], origin: RawCandidate["origin"]): RawCandidate[] {
  return results.map((r, idx) => ({
    id: `${r.source}-${r.url}`,
    url: r.url,
    title: r.title,
    platform: r.source,
    uploader: r.uploader,
    thumb: r.thumb,
    durationSec: r.durationSec,
    views: r.views,
    vertical: r.vertical,
    origin,
    originRank: idx,
  }));
}

async function crossPlatformSearch(query: string, sources: SearchSource[], limitPerSource: number): Promise<RawCandidate[]> {
  const settled = await Promise.allSettled(sources.map((src) => search(src, query, limitPerSource)));
  const out: RawCandidate[] = [];
  for (const s of settled) {
    if (s.status === "fulfilled") {
      out.push(...fromSearchResults(s.value.items, "cross"));
    }
  }
  return out;
}

interface RankContext {
  title: string;
  normTitle: string;
  tokens: Set<string>;
  bigrams: Set<string>;
  ep: number | null;
  platform: string;
  uploader: string | null;
  durationSec: number | null;
  vertical: boolean;
  preferChannels: Set<string>;
  scope: SuggestionScope;
}

export function scoreAndFilterCandidates(
  ctx: RankContext,
  raw: RawCandidate[],
  exclude: { ytId: string | null; dmId: string | null; sourceUrl: string; currentMediaId: string | null },
  libraryItems: MediaItem[],
): ApiSuggestionItem[] {
  const libByUrl = new Map<string, MediaItem>();
  const libByExtractor = new Map<string, MediaItem>();
  for (const item of libraryItems) {
    if (item.sourceUrl) libByUrl.set(item.sourceUrl.trim(), item);
    if (item.extractorId) libByExtractor.set(`${item.platform}:${item.extractorId.toLowerCase()}`, item);
  }

  const isShortContext = ctx.vertical || (ctx.durationSec !== null && ctx.durationSec > 0 && ctx.durationSec <= 125);
  const isLongContext = !ctx.vertical && ctx.durationSec !== null && ctx.durationSec >= 1200;
  const ctxUploaderNorm = ctx.uploader?.trim().toLowerCase() ?? "";

  const bestByKey = new Map<string, ApiSuggestionItem>();
  const seenTitles = new Set<string>();
  if (ctx.normTitle.length >= 6) seenTitles.add(ctx.normTitle);

  for (const cand of raw) {
    const candYt = extractYouTubeId({ url: cand.url, platform: cand.platform });
    const candDm = extractDailymotionId({ url: cand.url, platform: cand.platform });
    if (exclude.ytId && candYt && candYt === exclude.ytId) continue;
    if (exclude.dmId && candDm && candDm.toLowerCase() === exclude.dmId.toLowerCase()) continue;
    if (exclude.sourceUrl && cand.url && cand.url.trim() === exclude.sourceUrl) continue;
    if (exclude.currentMediaId && cand.libraryMediaId === exclude.currentMediaId) continue;

    const candNormTitle = normalizeTitle(cand.title);
    if (!candNormTitle) continue;
    if (ctx.normTitle && candNormTitle === ctx.normTitle) continue;

    const dedupeKey = candYt
      ? `yt:${candYt}`
      : candDm
        ? `dm:${candDm.toLowerCase()}`
        : cand.libraryMediaId
          ? `lib:${cand.libraryMediaId}`
          : cand.url.trim().toLowerCase();

    const existingLib =
      (candYt ? libByExtractor.get(`youtube:${candYt.toLowerCase()}`) : undefined) ??
      (candDm ? libByExtractor.get(`dailymotion:${candDm.toLowerCase()}`) : undefined) ??
      (cand.url ? libByUrl.get(cand.url.trim()) : undefined);
    const libraryMediaId = cand.libraryMediaId ?? existingLib?.id;

    const candTokensArr = tokenize(cand.title);
    const candTokens = new Set(candTokensArr);
    const candBigrams = bigrams(candTokensArr);
    const tokenSim = jaccard(ctx.tokens, candTokens);
    const bigramSim = jaccard(ctx.bigrams, candBigrams);

    const candUploaderNorm = cand.uploader?.trim().toLowerCase() ?? "";
    const sameChannel =
      cand.origin === "channel" ||
      (Boolean(ctxUploaderNorm && candUploaderNorm) && ctxUploaderNorm === candUploaderNorm);

    if (ctx.scope === "channel" && !sameChannel) continue;

    const candEp = extractEpisodeNumber(cand.title);
    const isNextPart = ctx.ep !== null && candEp !== null && candEp === ctx.ep + 1 && tokenSim >= 0.15;

    const candIsShort = cand.vertical || (cand.durationSec !== null && cand.durationSec > 0 && cand.durationSec <= 135);
    const candIsLong = !cand.vertical && cand.durationSec !== null && cand.durationSec >= 900;

    let formatScore = 0;
    if (isShortContext) {
      if (candIsShort) formatScore = 0.24;
      else if (candIsLong) formatScore = -0.45;
      else if (cand.durationSec !== null && cand.durationSec > 240) formatScore = -0.3;
    } else if (isLongContext) {
      if (candIsLong) formatScore = 0.2;
      else if (candIsShort) formatScore = -0.25;
    }

    const originScore =
      cand.origin === "channel"
        ? 0.62 * Math.max(0.6, 1 - cand.originRank * 0.015)
        : cand.origin === "upnext"
          ? 0.36 * Math.max(0.4, 1 - cand.originRank * 0.025)
          : cand.origin === "cross"
            ? 0.24 * Math.max(0.5, 1 - cand.originRank * 0.03)
            : cand.origin === "search"
              ? 0.34 * Math.max(0.5, 1 - cand.originRank * 0.025)
              : 0.16;

    const samePlatformBonus = cand.platform === ctx.platform ? 0.08 : 0;
    const tasteBonus = candUploaderNorm && ctx.preferChannels.has(candUploaderNorm) ? 0.12 : 0;
    const viewsBonus = cand.views && cand.views > 0 ? Math.min(0.08, (Math.log10(cand.views + 1) / 7) * 0.08) : 0;

    if (
      cand.origin === "upnext" &&
      !sameChannel &&
      isShortContext &&
      !candIsShort &&
      tokenSim < 0.08 &&
      bigramSim === 0
    ) {
      continue;
    }

    if (
      (cand.origin === "cross" || cand.origin === "library") &&
      !sameChannel &&
      tokenSim < 0.08 &&
      bigramSim === 0 &&
      ctx.scope !== "all"
    ) {
      continue;
    }

    const score =
      originScore +
      (sameChannel && cand.origin !== "channel" ? 0.36 : 0) +
      (isNextPart ? 0.38 : 0) +
      tokenSim * 0.32 +
      bigramSim * 0.22 +
      formatScore +
      samePlatformBonus +
      tasteBonus +
      viewsBonus +
      (libraryMediaId ? 0.06 : 0);

    let reason: SuggestionReason = "related";
    if (libraryMediaId && cand.origin === "library") reason = "in library";
    else if (isNextPart) reason = "next part";
    else if (sameChannel) reason = "same channel";
    else if (cand.origin === "upnext") reason = "up next";
    else if (cand.origin === "cross" && cand.platform !== ctx.platform) reason = "cross-site";
    else if (cand.origin === "search") reason = "search";
    else if (cand.views && cand.views >= 100_000) reason = "popular";

    const scoredItem: ApiSuggestionItem = {
      id: cand.id,
      url: cand.url,
      title: cand.title,
      platform: cand.platform,
      uploader: cand.uploader,
      thumb: cand.thumb,
      durationSec: cand.durationSec,
      views: cand.views,
      vertical: cand.vertical,
      reason,
      score: Math.round(score * 1000) / 1000,
      ...(libraryMediaId ? { libraryMediaId } : {}),
    };

    const prev = bestByKey.get(dedupeKey);
    if (!prev || scoredItem.score > prev.score) {
      bestByKey.set(dedupeKey, scoredItem);
    }
  }

  const sorted = [...bestByKey.values()]
    .sort((a, b) => b.score - a.score)
    .filter((item) => {
      const norm = normalizeTitle(item.title);
      if (seenTitles.has(norm)) return false;
      seenTitles.add(norm);
      return true;
    });

  if (ctx.scope === "smart") {
    const channelItems = sorted.filter((i) => i.reason === "same channel" || i.reason === "next part");
    const otherItems = sorted.filter((i) => i.reason !== "same channel" && i.reason !== "next part");
    if (channelItems.length > 0 && otherItems.length > 0) {
      const blended: ApiSuggestionItem[] = [];
      let ci = 0;
      let oi = 0;
      const pattern: ("c" | "o")[] = ["c", "c", "c", "o", "c", "c", "o", "c"];
      for (const slot of pattern) {
        if (slot === "c" && ci < channelItems.length) blended.push(channelItems[ci++]);
        else if (slot === "o" && oi < otherItems.length) blended.push(otherItems[oi++]);
        else if (ci < channelItems.length) blended.push(channelItems[ci++]);
        else if (oi < otherItems.length) blended.push(otherItems[oi++]);
      }
      const rest = [...channelItems.slice(ci), ...otherItems.slice(oi)].sort((a, b) => b.score - a.score);
      return [...blended, ...rest];
    }
  }

  return sorted;
}

function buildSearchPhrase(title: string, uploader: string | null): string {
  const toks = tokenize(title).slice(0, 5);
  if (toks.length >= 2) return toks.join(" ");
  if (uploader) return `${uploader} ${toks.join(" ")}`.trim();
  return normalizeTitle(title).slice(0, 48);
}

export async function handleSuggestions(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== "/api/suggestions" || req.method !== "GET") return false;
  if (!rateLimit(req, res, "suggest", config.rateLimitMax * 4)) return true;

  const sourceUrl = (url.searchParams.get("url") ?? "").trim();
  const title = (url.searchParams.get("title") ?? "").trim().slice(0, 200);
  const platform = (url.searchParams.get("platform") ?? "local").trim().toLowerCase();
  const extractorId = (url.searchParams.get("extractorId") ?? "").trim();
  const uploaderParam = (url.searchParams.get("uploader") ?? "").trim() || null;
  const filename = (url.searchParams.get("filename") ?? "").trim();
  const currentMediaId = (url.searchParams.get("currentMediaId") ?? "").trim() || null;
  const durationSecRaw = Number(url.searchParams.get("durationSec"));
  const durationSec = Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? durationSecRaw : null;
  const vertical = url.searchParams.get("vertical") === "1" || /\/shorts\//i.test(sourceUrl);
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const customQuery = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const rawScope = (url.searchParams.get("scope") ?? "smart").trim().toLowerCase();
  const scope: SuggestionScope = rawScope === "channel" || rawScope === "all" ? rawScope : "smart";
  const preferParam = (url.searchParams.get("prefer") ?? "").trim();
  const preferChannels = new Set(
    preferParam
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  if (sourceUrl && config.isPublic && !(await isPublicUrl(sourceUrl))) {
    sendJson(res, 400, { status: "error", error: { code: "error.api.link.invalid" } });
    return true;
  }

  const cacheKey = JSON.stringify({
    sourceUrl,
    title: normalizeTitle(title),
    platform,
    extractorId,
    uploaderParam,
    durationBucket: durationSec ? Math.round(durationSec / 60) : 0,
    vertical,
    customQuery: customQuery.toLowerCase(),
    scope,
    prefer: [...preferChannels].sort().join(","),
    currentMediaId,
  });

  const cached = poolCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    const start = (page - 1) * PAGE_SIZE;
    const slice = cached.items.slice(start, start + PAGE_SIZE);
    const resp: ApiSuggestionsResponse = {
      items: slice,
      page,
      hasMore: start + PAGE_SIZE < cached.items.length,
      total: cached.items.length,
      scope,
      resolvedChannel: cached.resolvedChannel,
      resolvedPlatform: cached.resolvedPlatform,
    };
    sendJson(res, 200, resp);
    return true;
  }

  const libraryItems: MediaItem[] = config.isPublic
    ? []
    : await stores.catalog.listMedia({ limit: 200 }).catch(() => []);

  let ytId = extractYouTubeId({ url: sourceUrl, extractorId, platform, filename });
  const dmId = extractDailymotionId({ url: sourceUrl, extractorId, platform, filename, title });
  let resolvedChannel: string | null = uploaderParam;
  let resolvedPlatform = ytId ? "youtube" : dmId ? "dailymotion" : platform;

  const rawCandidates: RawCandidate[] = [];

  if (customQuery) {
    const targets: SearchSource[] =
      scope === "all"
        ? ["youtube", "dailymotion", "tiktok", "instagram"]
        : resolvedPlatform === "dailymotion"
          ? ["dailymotion", "youtube"]
          : ["youtube", "dailymotion", "tiktok"];
    const found = await crossPlatformSearch(customQuery, targets, 12);
    for (const c of found) {
      c.origin = "search";
      rawCandidates.push(c);
    }
  } else {
    if (!ytId && !dmId && platform === "youtube" && title) {
      try {
        const lookup = await search("youtube", title, 3);
        const normTarget = normalizeTitle(title);
        const match =
          lookup.items.find((x) => normalizeTitle(x.title) === normTarget) ?? lookup.items[0];
        if (match) {
          ytId = extractYouTubeId({ url: match.url, platform: "youtube" });
          if (!resolvedChannel && match.uploader) resolvedChannel = match.uploader;
          resolvedPlatform = "youtube";
        }
      } catch {
        resolvedPlatform = "youtube";
      }
    }

    if (ytId) {
      const next = await fetchYouTubeNext(ytId);
      if (next.ownerName) resolvedChannel = next.ownerName;
      rawCandidates.push(...next.related);

      if (next.channelId) {
        const isShort = vertical || (durationSec !== null && durationSec <= 125);
        const tabJobs = isShort
          ? [
              fetchYouTubeChannelTab(next.channelId, resolvedChannel, "shorts"),
              fetchYouTubeChannelTab(next.channelId, resolvedChannel, "videos"),
            ]
          : [
              fetchYouTubeChannelTab(next.channelId, resolvedChannel, "videos"),
              fetchYouTubeChannelTab(next.channelId, resolvedChannel, "shorts"),
            ];
        const [primaryTab, secondaryTab] = await Promise.all(tabJobs);
        rawCandidates.push(...primaryTab, ...secondaryTab.slice(0, 8));
      }
    } else if (dmId) {
      const dm = await fetchDailymotionPool(dmId);
      if (dm.ownerName) resolvedChannel = dm.ownerName;
      rawCandidates.push(...dm.items);
    }

    const phrase = buildSearchPhrase(title, resolvedChannel);
    if (scope === "all" && phrase) {
      const crossSources: SearchSource[] = ["youtube", "tiktok", "instagram", "dailymotion"];
      const cross = await crossPlatformSearch(phrase, crossSources, 8);
      rawCandidates.push(...cross);
    } else if (!ytId && !dmId && phrase) {
      const jobs: Promise<RawCandidate[]>[] = [];
      if (resolvedChannel && (platform === "tiktok" || platform === "instagram")) {
        jobs.push(
          search(platform as SearchSource, resolvedChannel, 12)
            .then((r) => fromSearchResults(r.items, "channel"))
            .catch(() => []),
        );
      }
      jobs.push(
        crossPlatformSearch(phrase, ["youtube", "dailymotion"], 10).catch(() => []),
      );
      const settled = await Promise.all(jobs);
      for (const batch of settled) rawCandidates.push(...batch);
    }
  }

  const apiBase = baseUrl(req);
  for (let i = 0; i < libraryItems.length; i++) {
    const item = libraryItems[i];
    if (currentMediaId && item.id === currentMediaId) continue;
    rawCandidates.push({
      id: `lib-${item.id}`,
      url: item.sourceUrl ?? "",
      title: item.title,
      platform: item.platform,
      uploader: item.uploader,
      thumb: item.width && item.height ? `${apiBase}/api/media/${encodeURIComponent(item.id)}/thumb` : null,
      durationSec: item.durationSec,
      views: null,
      vertical: Boolean(item.height && item.width && item.height > item.width),
      origin: "library",
      originRank: i,
      libraryMediaId: item.id,
    });
  }

  const tokensArr = tokenize(customQuery || title);
  const rankCtx: RankContext = {
    title: customQuery || title,
    normTitle: normalizeTitle(customQuery || title),
    tokens: new Set(tokensArr),
    bigrams: bigrams(tokensArr),
    ep: customQuery ? null : extractEpisodeNumber(title),
    platform: resolvedPlatform,
    uploader: resolvedChannel,
    durationSec,
    vertical,
    preferChannels,
    scope,
  };

  const ranked = scoreAndFilterCandidates(
    rankCtx,
    rawCandidates,
    { ytId, dmId, sourceUrl, currentMediaId },
    libraryItems,
  );

  poolCache.set(cacheKey, {
    at: Date.now(),
    items: ranked,
    resolvedChannel,
    resolvedPlatform,
  });

  const start = (page - 1) * PAGE_SIZE;
  const slice = ranked.slice(start, start + PAGE_SIZE);
  const response: ApiSuggestionsResponse = {
    items: slice,
    page,
    hasMore: start + PAGE_SIZE < ranked.length,
    total: ranked.length,
    scope,
    resolvedChannel,
    resolvedPlatform,
  };

  sendJson(res, 200, response);
  return true;
}
