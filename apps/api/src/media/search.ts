import type { SearchResult, SearchSource } from "@vpd/shared";
import { config } from "../config.js";
import { hasInstagramTestCookies } from "./preview.js";
import { run, type RunResult } from "./proc.js";
import { CoolingDown, DiskCache, RateGate, retryAfterHeader, shared } from "./searchCache.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const MINUTE = 60_000;
const FRESH_MS = 15 * MINUTE;
const WEB_FRESH_MS = 60 * MINUTE;
const STALE_MS = 7 * 24 * 60 * MINUTE;
const COVER_BUDGET_MS = 6_000;
const META_TTL_MS = 24 * 60 * MINUTE;
const META_MISS_TTL_MS = 30 * MINUTE;

type WebSource = "tiktok" | "instagram";
const isWebSource = (s: SearchSource): s is WebSource => s === "tiktok" || s === "instagram";
const freshFor = (source: SearchSource) => (isWebSource(source) ? WEB_FRESH_MS : FRESH_MS);
const RATE_LIMIT_TEXT = /HTTP Error 429|Too Many Requests|rate.?limit/i;

const gates = {
  youtube: new RateGate("youtube", { gapMs: 300, cooldownMs: 2 * MINUTE, concurrency: 2 }),
  soundcloud: new RateGate("soundcloud", { gapMs: 300, cooldownMs: 2 * MINUTE, concurrency: 2 }),
  dailymotion: new RateGate("dailymotion", { gapMs: 200, cooldownMs: 2 * MINUTE, concurrency: 2 }),
  tavily: new RateGate("tavily", { gapMs: 1_000, cooldownMs: MINUTE, concurrency: 1 }),
  "brave-api": new RateGate("brave-api", { gapMs: 1_100, cooldownMs: MINUTE, concurrency: 1 }),
  brave: new RateGate("brave", { gapMs: 2_500, cooldownMs: 3 * MINUTE, concurrency: 1 }),
  ddg: new RateGate("ddg", { gapMs: 3_000, cooldownMs: 3 * MINUTE, concurrency: 1 }),
  "tiktok-meta": new RateGate("tiktok-meta", { gapMs: 400, cooldownMs: 5 * MINUTE, concurrency: 2 }),
  "instagram-meta": new RateGate("instagram-meta", { gapMs: 1_000, cooldownMs: 5 * MINUTE, concurrency: 1 }),
};

type KeyedApi = "tavily" | "brave-api";
const apiKeys: Record<KeyedApi, string> = { tavily: config.tavilyApiKey, "brave-api": config.braveSearchApiKey };
const usage = new DiskCache<number>("search-api-usage", 48);
const monthKey = (api: KeyedApi) => `${api}:${new Date().toISOString().slice(0, 7)}`;
const usedThisMonth = (api: KeyedApi) => usage.fresh(monthKey(api), 32 * 24 * 60 * MINUTE) ?? 0;
const exhaustedUntil = new Map<KeyedApi, number>();

function spend(api: KeyedApi): void {
  if (usedThisMonth(api) >= config.searchApiMonthlyLimit || (exhaustedUntil.get(api) ?? 0) > Date.now()) {
    throw new SearchError(`${api} monthly quota used up`);
  }
  usage.set(monthKey(api), usedThisMonth(api) + 1);
}

function quotaGone(api: KeyedApi): never {
  const now = new Date();
  exhaustedUntil.set(api, Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  throw new SearchError(`the ${api} plan limit is used up for this month`);
}

const hasSearchApi = () => Boolean(config.tavilyApiKey || config.braveSearchApiKey);

export function searchStatus() {
  const engines = Object.fromEntries(
    Object.entries(gates).map(([name, gate]) => [name, { coolingDownSec: Math.ceil(gate.coolingDownMs() / 1000) }]),
  ) as Record<keyof typeof gates, { coolingDownSec: number }>;
  const apis = (Object.keys(apiKeys) as KeyedApi[])
    .filter((api) => apiKeys[api])
    .map((api) => ({ api, usedThisMonth: usedThisMonth(api), monthlyLimit: config.searchApiMonthlyLimit }));
  return { engines, searchApiKey: hasSearchApi(), apis };
}

export class SearchError extends Error {
  constructor(message: string, readonly retryAfterSec?: number) {
    super(message);
  }
}

const results = new DiskCache<SearchResult[]>("search-results", 400);
const inflightSearches = new Map<string, Promise<SearchResult[]>>();

export async function search(source: SearchSource, query: string, limit: number): Promise<{ items: SearchResult[]; cached: boolean }> {
  const key = `${source}\n${limit}\n${query.toLowerCase().replace(/\s+/g, " ")}`;
  const fresh = results.fresh(key, freshFor(source));
  if (fresh) {
    if (isWebSource(source)) void withCovers(key, fresh);
    return { items: withKnownCovers(fresh), cached: true };
  }
  try {
    return { items: await shared(inflightSearches, key, () => searchLive(key, source, query, limit)), cached: false };
  } catch (err) {
    const stale = results.fresh(key, STALE_MS);
    if (stale) return { items: withKnownCovers(stale), cached: true };
    if (err instanceof CoolingDown) throw cooling(source, err.retryAfterMs);
    throw err;
  }
}

async function searchLive(key: string, source: SearchSource, query: string, limit: number): Promise<SearchResult[]> {
  const found = await PROVIDERS[source](query, limit);
  const items = isWebSource(source) ? await withCovers(key, found) : found;
  results.set(key, items);
  return items;
}

const cooling = (source: SearchSource, ms: number) => {
  const min = Math.max(1, Math.ceil(ms / MINUTE));
  const hint = isWebSource(source) && !hasSearchApi() && !config.isPublic ? ". Set TAVILY_API_KEY in .env.local (free, 1,000 searches a month) for reliable search" : "";
  return new SearchError(`${source} search is cooling down after a rate limit; ready again in about ${min} min${hint}`, Math.ceil(ms / 1000));
};

const PROVIDERS: Record<SearchSource, (q: string, n: number) => Promise<SearchResult[]>> = {
  youtube: (q, n) => ytdlpSearch("youtube", `ytsearch${n}:${q}`),
  soundcloud: (q, n) => ytdlpSearch("soundcloud", `scsearch${n}:${q}`),
  dailymotion: dailymotionSearch,
  tiktok: (q, n) => webSearch("tiktok", q, n),
  instagram: (q, n) => webSearch("instagram", q, n),
};

interface FlatEntry {
  id?: string;
  url?: string;
  webpage_url?: string;
  title?: string;
  duration?: number;
  uploader?: string;
  channel?: string;
  view_count?: number;
  thumbnails?: { url?: string; width?: number }[];
}

async function ytdlpSearch(source: "youtube" | "soundcloud", expr: string): Promise<SearchResult[]> {
  const gate = gates[source];
  const out = await gate.run(() => run(config.ytdlp, ["--flat-playlist", "-J", "--no-warnings", "--color", "never", expr], { timeoutMs: 30_000 }));
  if (out.code !== 0 && RATE_LIMIT_TEXT.test(out.stderr)) throw gate.limited();
  if (out.code !== 0) throw new SearchError(out.stderr.trim().split("\n").at(-1) || "yt-dlp search failed");
  let entries: FlatEntry[] = [];
  try {
    entries = (JSON.parse(out.stdout) as { entries?: FlatEntry[] }).entries ?? [];
  } catch {
    throw new SearchError("yt-dlp returned unreadable search output");
  }
  return entries.flatMap((e) => {
    const url = e.webpage_url ?? e.url;
    if (!url || !e.title) return [];
    const vertical = /\/shorts\//.test(url);
    let thumb = [...(e.thumbnails ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0)).find((t) => t.url)?.url ?? null;
    if (source === "youtube" && e.id) thumb = `https://i.ytimg.com/vi/${e.id}/${vertical ? "oar2" : "hqdefault"}.jpg`;
    return [
      {
        source,
        url,
        title: e.title,
        thumb,
        durationSec: typeof e.duration === "number" ? Math.round(e.duration) : null,
        uploader: e.uploader ?? e.channel ?? null,
        views: typeof e.view_count === "number" ? e.view_count : null,
        vertical,
      },
    ];
  });
}

async function dailymotionSearch(q: string, n: number): Promise<SearchResult[]> {
  const fields = "id,title,thumbnail_360_url,duration,views_total,owner.screenname";
  const gate = gates.dailymotion;
  const res = await gate.run(() =>
    fetch(`https://api.dailymotion.com/videos?search=${encodeURIComponent(q)}&fields=${fields}&limit=${n}&sort=relevance`, {
      signal: AbortSignal.timeout(15_000),
    }),
  );
  if (res.status === 429) throw gate.limited(retryAfterHeader(res));
  if (!res.ok) throw new SearchError(`dailymotion answered ${res.status}`);
  const data = (await res.json()) as { list?: Record<string, unknown>[] };
  return (data.list ?? []).map((v) => ({
    source: "dailymotion" as const,
    url: `https://www.dailymotion.com/video/${String(v.id)}`,
    title: String(v.title ?? v.id),
    thumb: typeof v.thumbnail_360_url === "string" ? v.thumbnail_360_url : null,
    durationSec: typeof v.duration === "number" ? v.duration : null,
    uploader: typeof v["owner.screenname"] === "string" ? (v["owner.screenname"] as string) : null,
    views: typeof v.views_total === "number" ? v.views_total : null,
    vertical: false,
  }));
}

const SITE: Record<WebSource, { filter: string; video: RegExp }> = {
  tiktok: { filter: "site:tiktok.com", video: /^https:\/\/(www\.)?tiktok\.com\/@[^/]+\/video\/\d+/ },
  instagram: { filter: "site:instagram.com", video: /^https:\/\/(www\.)?instagram\.com\/(?:[^/]+\/)?(reels?|p)\/[A-Za-z0-9_-]+/ },
};

const decodeHtml = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();

const jsString = (s: string) => {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return s;
  }
};

type Engine = readonly [KeyedApi | "brave" | "ddg", (source: WebSource, q: string, n: number) => Promise<SearchResult[]>];
const SCRAPED_ENGINES: Engine[] = [
  ["brave", braveSearch],
  ["ddg", ddgSearch],
];
const KEYED_ENGINES: Engine[] = [
  ["tavily", tavilySearch],
  ["brave-api", braveApiSearch],
];
const engines = (): Engine[] => [...KEYED_ENGINES.filter(([api]) => apiKeys[api as KeyedApi]), ...SCRAPED_ENGINES];

async function webSearch(source: WebSource, q: string, n: number): Promise<SearchResult[]> {
  let firstError: unknown = null;
  let soonestRetryMs = Infinity;
  for (const [name, engine] of engines()) {
    try {
      const found = await gates[name].run(() => engine(source, q, n));
      if (found.length) return found;
    } catch (err) {
      if (err instanceof CoolingDown) soonestRetryMs = Math.min(soonestRetryMs, err.retryAfterMs);
      else firstError ??= err;
    }
  }
  if (firstError) throw firstError;
  if (soonestRetryMs !== Infinity) throw new CoolingDown("web search", soonestRetryMs);
  return [];
}

async function fetchEngine(gate: RateGate, url: string, language: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": language }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 429 || res.status === 202) throw gate.limited(retryAfterHeader(res));
  if (!res.ok) throw new SearchError(`web search answered ${res.status}`);
  return res.text();
}

interface BraveApiHit {
  title?: string;
  url?: string;
  description?: string;
  thumbnail?: { src?: string };
  video?: { duration?: string; creator?: string };
}

const clockToSec = (clock?: string) => {
  const parts = clock?.split(":").map(Number) ?? [];
  return parts.length && parts.every(Number.isFinite) ? parts.reduce((acc, p) => acc * 60 + p, 0) : null;
};

const DOMAIN: Record<WebSource, string> = { tiktok: "tiktok.com", instagram: "instagram.com" };

function webResult(source: WebSource, url: string, rawTitle: string, rawCaption: string, extra: Partial<SearchResult> = {}): SearchResult {
  const title = decodeHtml(rawTitle).replace(/\s*[|·•-]\s*(TikTok|Instagram)\s*$/i, "").trim();
  const caption = decodeHtml(rawCaption);
  const generic = !title || /^.{0,40}\(@[^)]+\)$/.test(title) || /on (TikTok|Instagram)$/i.test(title);
  return {
    source,
    url,
    title: (generic && caption ? caption : title || caption || `${source} video`).slice(0, 200),
    thumb: null,
    durationSec: null,
    uploader: /\/@([^/]+)\//.exec(url)?.[1] ?? null,
    views: null,
    vertical: true,
    ...extra,
  };
}

async function tavilySearch(source: WebSource, q: string, n: number): Promise<SearchResult[]> {
  spend("tavily");
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.tavilyApiKey}` },
    body: JSON.stringify({ query: q, search_depth: "basic", max_results: 20, include_domains: [DOMAIN[source]] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 429) throw gates.tavily.limited(retryAfterHeader(res));
  if (res.status === 401) throw new SearchError("the Tavily API key was refused; check TAVILY_API_KEY");
  if (res.status === 432 || res.status === 433) quotaGone("tavily");
  if (!res.ok) throw new SearchError(`Tavily answered ${res.status}`);
  const data = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  const seen = new Set<string>();
  const found: SearchResult[] = [];
  for (const hit of data.results ?? []) {
    const v = hit.url ? SITE[source].video.exec(hit.url) : null;
    if (!v || seen.has(v[0])) continue;
    seen.add(v[0]);
    found.push(webResult(source, v[0], hit.title ?? "", (hit.content ?? "").slice(0, 300)));
    if (found.length >= n) break;
  }
  return found;
}

async function braveApiSearch(source: WebSource, q: string, n: number): Promise<SearchResult[]> {
  spend("brave-api");
  const site = SITE[source];
  const params = new URLSearchParams({ q: `${q} ${site.filter}`, count: "20" });
  const res = await fetch(`https://api.search.brave.com/res/v1/web/search?${params}`, {
    headers: { Accept: "application/json", "X-Subscription-Token": config.braveSearchApiKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 429) throw gates["brave-api"].limited(retryAfterHeader(res));
  if (res.status === 401 || res.status === 403) throw new SearchError("the Brave Search API key was refused; check BRAVE_SEARCH_API_KEY");
  if (!res.ok) throw new SearchError(`Brave Search API answered ${res.status}`);
  const data = (await res.json()) as { web?: { results?: BraveApiHit[] }; videos?: { results?: BraveApiHit[] } };
  const seen = new Set<string>();
  const found: SearchResult[] = [];
  for (const hit of [...(data.videos?.results ?? []), ...(data.web?.results ?? [])]) {
    const v = hit.url ? site.video.exec(hit.url) : null;
    if (!v || seen.has(v[0])) continue;
    seen.add(v[0]);
    const base = webResult(source, v[0], hit.title ?? "", hit.description ?? "");
    found.push({ ...base, thumb: hit.thumbnail?.src ?? null, durationSec: clockToSec(hit.video?.duration), uploader: base.uploader ?? hit.video?.creator ?? null });
    if (found.length >= n) break;
  }
  return found;
}

async function braveSearch(source: WebSource, q: string, n: number): Promise<SearchResult[]> {
  const site = SITE[source];
  const html = await fetchEngine(gates.brave, `https://search.brave.com/search?q=${encodeURIComponent(`${q} ${site.filter}`)}`, "en-US,en");
  const seen = new Set<string>();
  const found: SearchResult[] = [];
  for (const chunk of html.split('{title:"').slice(1)) {
    const original = /original:"(https:[^"]+)"/.exec(chunk)?.[1];
    const v = original ? site.video.exec(jsString(original)) : null;
    if (!v || seen.has(v[0])) continue;
    seen.add(v[0]);
    const rawTitle = /^((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1] ?? "";
    const desc = /description:"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1];
    const thumb = /thumbnail:\{src:"(https:\/\/imgs\.search\.brave\.com\/[^"]+)"/.exec(chunk)?.[1] ?? null;
    const title = decodeHtml(jsString(rawTitle)).replace(/\s*[|·•-]\s*(TikTok|Instagram)\s*$/i, "").trim();
    const caption = desc ? decodeHtml(jsString(desc)) : "";
    const generic = !title || /^.{0,40}\(@[^)]+\)$/.test(title) || /on (TikTok|Instagram)$/i.test(title);
    found.push({
      source,
      url: v[0],
      title: (generic && caption ? caption : title || caption || `${source} video`).slice(0, 200),
      thumb: thumb ? jsString(thumb) : null,
      durationSec: null,
      uploader: /\/@([^/]+)\//.exec(v[0])?.[1] ?? null,
      views: null,
      vertical: true,
    });
    if (found.length >= n) break;
  }
  return found;
}

async function ddgSearch(source: WebSource, q: string, n: number): Promise<SearchResult[]> {
  const site = SITE[source];
  const html = await fetchEngine(gates.ddg, `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${q} ${site.filter}`)}`, "en");
  if (/anomaly-modal|Unfortunately, bots use DuckDuckGo/i.test(html)) throw gates.ddg.limited();
  const seen = new Set<string>();
  const found: SearchResult[] = [];
  const re = /<a rel="nofollow" class="result__a" href="[^"]*?uddg=([^&"]+)[^"]*">([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(re)) {
    const v = site.video.exec(decodeURIComponent(m[1]).split("?")[0].replace(/\/$/, ""));
    if (!v || seen.has(v[0])) continue;
    seen.add(v[0]);
    const title = decodeHtml(m[2]).replace(/\s*[|·•-]\s*(TikTok|Instagram)\s*$/i, "").trim();
    found.push({ source, url: v[0], title: title || `${source} video`, thumb: null, durationSec: null, uploader: /\/@([^/]+)\//.exec(v[0])?.[1] ?? null, views: null, vertical: true });
    if (found.length >= n) break;
  }
  return found;
}

export type CardMeta = Pick<SearchResult, "thumb" | "title" | "durationSec" | "uploader">;
const metas = new DiskCache<CardMeta | null>("card-meta", 3000);
const inflightMeta = new Map<string, Promise<CardMeta | null>>();

const videoKey = (url: string) => (SITE.tiktok.video.exec(url) ?? SITE.instagram.video.exec(url))?.[0] ?? null;

function knownMeta(key: string): CardMeta | null | undefined {
  const e = metas.entry(key);
  if (!e) return undefined;
  return Date.now() - e.at < (e.value ? META_TTL_MS : META_MISS_TTL_MS) ? e.value : undefined;
}

function withKnownCovers(items: SearchResult[]): SearchResult[] {
  return items.map((item) => {
    const key = videoKey(item.url);
    const meta = key ? knownMeta(key) : null;
    if (!meta) return item;
    return { ...item, thumb: meta.thumb ?? item.thumb, title: meta.title || item.title, durationSec: meta.durationSec ?? item.durationSec, uploader: meta.uploader ?? item.uploader };
  });
}

async function withCovers(resultKey: string, items: SearchResult[]): Promise<SearchResult[]> {
  const missing = items
    .filter((i) => {
      const key = videoKey(i.url);
      return key !== null && knownMeta(key) === undefined;
    })
    .sort((a, b) => Number(Boolean(a.thumb)) - Number(Boolean(b.thumb)));
  if (missing.length === 0) return withKnownCovers(items);
  const all = Promise.allSettled(missing.map((i) => cardMeta(i.url))).then(() => {
    if (results.entry(resultKey)) results.set(resultKey, withKnownCovers(items));
  });
  await Promise.race([all, new Promise((r) => setTimeout(r, COVER_BUDGET_MS))]);
  return withKnownCovers(items);
}

export function cardMeta(url: string): Promise<CardMeta | null> {
  const key = videoKey(url);
  if (!key) return Promise.resolve(null);
  const known = knownMeta(key);
  if (known !== undefined) return Promise.resolve(known);
  return shared(inflightMeta, key, () => fetchMeta(key));
}

const META_ARGS = ["--no-warnings", "--ignore-no-formats-error", "--skip-download", "--no-playlist", "--color", "never", "--print", "%(thumbnail)s\t%(title)s\t%(duration)s\t%(uploader)s"];

async function fetchMeta(key: string): Promise<CardMeta | null> {
  const instagram = key.includes("instagram.com");
  const gate = instagram ? gates["instagram-meta"] : gates["tiktok-meta"];
  const ytdlp = (extra: string[]) => gate.run(() => run(config.ytdlp, [...META_ARGS, ...extra, key], { timeoutMs: 20_000 }));
  let out: RunResult;
  try {
    out = await ytdlp([]);
    if (out.code !== 0 && instagram && hasInstagramTestCookies() && !RATE_LIMIT_TEXT.test(out.stderr)) {
      out = await ytdlp(["--cookies", config.instagramCookiesFile]);
    }
  } catch (err) {
    if (err instanceof CoolingDown) return null;
    throw err;
  }
  if (out.code !== 0 && RATE_LIMIT_TEXT.test(out.stderr)) {
    gate.limited();
    return null;
  }
  const [thumb, title, dur, uploader] = (out.stdout.trim().split("\n").at(-1) ?? "").split("\t");
  const meta: CardMeta | null =
    out.code === 0 && thumb?.startsWith("http")
      ? {
          thumb,
          title: title && title !== "NA" && !/^(video|post) by /i.test(title) ? title : "",
          durationSec: Number(dur) > 0 ? Math.round(Number(dur)) : null,
          uploader: uploader && uploader !== "NA" ? uploader : null,
        }
      : null;
  metas.set(key, meta);
  return meta;
}
