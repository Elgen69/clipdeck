import type { MediaItem, SearchSource } from "@vpd/shared";

export interface Seed {
  id: string;
  kind: "because" | "uploader" | "topic" | "history";
  label: string;
  query: string;
  source: SearchSource;
}

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "in", "on", "to", "for", "with", "by", "at", "from", "is", "it", "this", "that",
  "my", "me", "you", "your", "i", "we", "our", "how", "why", "what", "when", "who", "made", "make", "made", "into",
  "full", "series", "movie", "episode", "episodes", "ep", "part", "video", "videos", "hd", "4k", "1080p", "720p", "official",
  "complete", "short", "shorts", "drama", "dramas", "eng", "english", "sub", "subs", "new", "all", "best", "vs",
  "mp4", "youtube", "tiktok", "instagram", "dailymotion", "reel", "reels",
]);

export function cleanTitle(title: string): string {
  let t = title
    .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/[\p{Extended_Pictographic}️]/gu, " ");
  t = t.split(/\s[|｜·•]\s|[|｜]/)[0];
  t = t.replace(/\s[-–—:]\s*(full\s+(series|movie|episode|drama)|complete|all episodes|official).*$/i, "");
  t = t.replace(/\s+/g, " ").trim();
  const words = t.split(" ");
  return (words.length > 7 ? words.slice(0, 7).join(" ") : t).replace(/[\s,.:;!?-]+$/, "");
}

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
}

export function sourceFor(item: MediaItem): SearchSource {
  const p = item.platform.toLowerCase();
  if (p.includes("youtube")) return "youtube";
  if (p.includes("tiktok")) return "tiktok";
  if (p.includes("instagram")) return "instagram";
  if (p.includes("soundcloud")) return "soundcloud";
  if (p.includes("dailymotion") || /\[x[a-z0-9]{5,10}\]/i.test(item.title + item.filename)) return "dailymotion";
  return "youtube";
}

const shortLabel = (s: string, n = 34) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function buildSeeds(library: MediaItem[], history: string[], max = 6): Seed[] {
  const seeds: Seed[] = [];
  const seen = new Set<string>();
  const push = (s: Seed) => {
    const key = `${s.source}:${s.query.toLowerCase()}`;
    if (!s.query || seen.has(key)) return;
    seen.add(key);
    seeds.push(s);
  };

  const recent = [...library].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  for (const item of recent.slice(0, 4)) {
    const q = cleanTitle(item.title);
    if (tokens(q).length === 0) continue;
    push({ id: `b:${item.id}`, kind: "because", label: `because you saved “${shortLabel(q)}”`, query: q, source: sourceFor(item) });
  }

  const byUploader = new Map<string, { n: number; item: MediaItem }>();
  for (const item of library) {
    const u = item.uploader?.trim();
    if (!u) continue;
    const e = byUploader.get(u) ?? { n: 0, item };
    e.n++;
    byUploader.set(u, e);
  }
  for (const [u, { item }] of [...byUploader].sort((a, b) => b[1].n - a[1].n).slice(0, 2)) {
    push({ id: `u:${u}`, kind: "uploader", label: `more from ${shortLabel(u, 28)}`, query: u, source: sourceFor(item) });
  }

  const freq = new Map<string, number>();
  for (const item of library) for (const t of new Set(tokens(item.title))) freq.set(t, (freq.get(t) ?? 0) + 1);
  const topic = [...freq].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (topic) push({ id: `t:${topic[0]}`, kind: "topic", label: `more “${topic[0]}”`, query: topic[0], source: "youtube" });

  for (const q of history.slice(0, 3)) push({ id: `h:${q}`, kind: "history", label: `you searched “${shortLabel(q, 28)}”`, query: q, source: "youtube" });

  return seeds.slice(0, max);
}

export function suggestedQueries(library: MediaItem[], history: string[], max = 6): string[] {
  const out: string[] = [];
  const add = (q: string) => {
    const k = q.toLowerCase().trim();
    if (k && k.length <= 40 && !out.some((o) => o.toLowerCase() === k)) out.push(q.trim());
  };
  history.slice(0, 2).forEach(add);
  [...library]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .forEach((item) => {
      const q = cleanTitle(item.title);
      if (tokens(q).length) add(q.split(" ").slice(0, 4).join(" "));
      if (item.uploader) add(item.uploader);
    });
  if (out.length < 3) ["lofi study mix", "short drama full episodes", "funny cats compilation"].forEach(add);
  return out.slice(0, max);
}

export function mediaKey(url: string | null | undefined): string | null {
  if (!url) return null;
  const yt = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i.exec(url);
  if (yt) return `yt:${yt[1]}`;
  const dm = /(?:dailymotion\.com\/video\/|dai\.ly\/)([a-z0-9]+)/i.exec(url);
  if (dm) return `dm:${dm[1].toLowerCase()}`;
  const tt = /tiktok\.com\/@[^/]+\/video\/(\d+)/.exec(url);
  if (tt) return `tt:${tt[1]}`;
  const ig = /instagram\.com\/(?:[^/]+\/)?(?:reels?|p)\/([\w-]+)/.exec(url);
  if (ig) return `ig:${ig[1]}`;
  return url.replace(/^https?:\/\/(www\.|m\.)?/i, "").replace(/[/?#]+$/, "").toLowerCase();
}

export function libraryIndex(library: MediaItem[]): Map<string, MediaItem> {
  const map = new Map<string, MediaItem>();
  for (const item of library) {
    const k = mediaKey(item.sourceUrl);
    if (k) map.set(k, item);
    const dm = /\[(x[a-z0-9]{5,10})\]/i.exec(item.filename);
    if (dm) map.set(`dm:${dm[1].toLowerCase()}`, item);
  }
  return map;
}
